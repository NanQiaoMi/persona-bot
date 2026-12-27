/**
 * 群聊编排：一轮用户消息 → 调度器选出发言人 → 依次生成（每人都能看到前面的人刚说了什么）
 * → 角色之间按需互相接话（有轮数上限）→ 以多气泡 SSE 事件推给前端 → 写入群聊记录。
 * 未配置模型时走离线群聊话术，保证零配置可演示。
 */
import { createBotFromIntent, createdReplyText } from '@/lib/persona/chat-create';
import { detectCreateBotIntent } from '@/lib/persona/create-intent';
import { getMascotConfigForPersona } from '@/components/workspace/mascot-palette';
import {
  buildGroupAntiEchoDirective,
  buildGroupSystemDirective,
  buildPeerRelationsDirective,
  collectGroupPeerBubbles,
  collectRoundOpeners,
  buildGroupTranscriptForSpeaker,
  GROUP_MAX_BOT_CHAIN,
  TRANSCRIPT_WINDOW,
  pickReactor,
  pickSpeakers,
  stripEchoedOpener,
  addressesEveryone,
  buildSleepingTip,
  findMentionedMembers,
  recentlyActiveSlugs,
} from '@/lib/group/director';
import { buildGroupMemoryDirective, refreshGroupMemory } from '@/lib/group/group-memory';
import { synthesizeGroupFallbackReply } from '@/lib/group/fallback';
import {
  computeRealisticTypingDelayMs,
  executeGrokChatTurn,
  type ChatTurnRequest,
  filterUnsavedUserTurns,
  mediaOnlyBursts,
  repliesToReplace,
  StreamEvent,
} from '@/lib/grok/stream-orchestrator';
import { EditNotAppliedError, findEditedMessage, type EditTarget } from '@/lib/chat/edit-turn';
import { lastTurnCreatedBot } from '@/lib/chat/last-turn';
import { keptEditNotice, keptReplyNotice, type DegradedReason } from '@/lib/llm/upstream-error';
import { messagePreviewText } from '@/lib/chat/preview';
import { TurnStoppedError } from '@/lib/chat/turn-stop';
import { QUICK_REACTIONS } from '@/lib/group/ambient-lines';
import { buildRecallDirective, recallEpisodes, worthRecalling } from '@/lib/persona/episodic-recall';
import { evolveTurnEmotion } from '@/lib/emotion/turn';
import { resolveLlmConfig } from '@/lib/llm/client';
import { getPresenceState } from '@/lib/persona/daily-rhythm';
import { storageRepo } from '@/lib/storage/repository';
import {
  ConversationMessage,
  GroupChat,
  MediaCard,
  MessageQuote,
  PersonaMode,
  PersonaRecord,
} from '@/lib/storage/types';

export interface GroupTurnRequest {
  groupId: string;
  /** 用户这轮说的话；kickoff 时可为空 */
  userText?: string;
  /** 用户连发的几条（合并成一轮）；提供时优先于 userText */
  userTurns?: Array<{ content: string; imageUrl?: string; timestamp?: string; quote?: MessageQuote }>;
  imageUrl?: string;
  timestamp?: string;
  mode?: PersonaMode;
  modelId?: string;
  /** 群刚建好：由主 bot 发开场白，再让成员接话 */
  kickoff?: boolean;
  /** 重新生成最后一轮：新回复出来后才换掉旧的 */
  regenerate?: boolean;
  /** 改了重发：userTurns 最后一条是改过的话，这里指明改的是哪一句 */
  editOf?: EditTarget;
  /** 这轮结束后有人只丢一句附和的概率（测试可设为 0 或 1），默认 0.2 */
  reactionChance?: number;
  /** 按这个时刻判断谁醒着（测试用），默认现在 */
  now?: Date;
  /** 客户端已断开连接时返回 true，跳过打字等待 */
  shouldSkipDelays?: () => boolean;
  /** 你点了「停止」：没说完的人不再继续说，已经发出的保留 */
  signal?: AbortSignal;
}

const USER_LABEL = '我（群主）';

async function sleep(ms: number, shouldSkip?: () => boolean): Promise<void> {
  if (process.env.VITEST || ms <= 0 || shouldSkip?.()) return;
  if (!shouldSkip || ms <= 250) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return;
  }
  let left = ms;
  while (left > 0) {
    if (shouldSkip()) return;
    const chunk = Math.min(250, left);
    await new Promise((resolve) => setTimeout(resolve, chunk));
    left -= chunk;
  }
}

function hashSeed(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

function botMeta(persona: Pick<PersonaRecord, 'slug' | 'name' | 'profile'>, idx = 0) {
  const m = getMascotConfigForPersona(persona.slug, persona.profile, idx);
  return { slug: persona.slug, name: persona.name, shape: m.shape, color: m.color };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 模型会模仿上下文里「名字：内容」的格式，给自己的话也加上名字前缀。
 * 这里认出本人的全名，以及空格前的第一段名字（如「陆凛 Zero」→「陆凛」），全角/半角冒号都算。
 */
function buildSelfPrefixPattern(speakerName?: string): RegExp | null {
  const full = (speakerName || '').trim();
  if (!full) return null;
  const variants = new Set<string>([full]);
  const first = full.split(/\s+/)[0];
  if (first) variants.add(first);
  const alts = [...variants]
    .sort((a, b) => b.length - a.length)
    .map((v) => escapeRegExp(v).replace(/\s+/g, '\\s*'));
  return new RegExp(`^\\s*(?:${alts.join('|')})\\s*[：:]\\s*`);
}

/** 去掉一个气泡里的本人名字前缀；多行都带前缀时拆成多个气泡 */
function stripSelfPrefix(bubble: string, pattern: RegExp | null): string[] {
  if (!pattern) return [bubble];
  const lines = bubble.split('\n');
  const prefixedCount = lines.filter((l) => pattern.test(l)).length;
  if (prefixedCount === 0) return [bubble];
  if (prefixedCount === 1) {
    return [lines.map((l) => l.replace(pattern, '')).join('\n')];
  }
  const segments: string[] = [];
  for (const line of lines) {
    if (pattern.test(line) || segments.length === 0) {
      segments.push(line.replace(pattern, ''));
    } else {
      segments[segments.length - 1] += `\n${line}`;
    }
  }
  return segments;
}

/** 群聊里去掉单聊专属的标签、本人名字前缀与多余空白，只保留 1~2 条短消息 */
export function normalizeGroupBursts(
  bursts: string[] | undefined,
  content: string,
  speakerName?: string
): string[] {
  const source = bursts && bursts.length > 0 ? bursts : content.split(/\n{2,}/);
  const selfPrefix = buildSelfPrefixPattern(speakerName);
  return source
    .map((b) =>
      b
        .replace(/\[(?:FOLLOWUP|EARLY|PHOTO|VOICE)[^\]]*\]/gi, '')
        // 模型偶尔用全角括号写标签（【STICKER: …】）或留下孤立的「】【」
        .replace(/【\s*(?:STICKER|PHOTO|VOICE|MOOD|BURST|FOLLOWUP|EARLY)[^】]*】/gi, '')
        .replace(/[【】]+(?=[。！？!?~～]*$)/g, '')
        .replace(/】\s*【/g, '')
        .trim()
    )
    .flatMap((b) => stripSelfPrefix(b, selfPrefix))
    .map((b) => b.trim())
    .filter(Boolean)
    .slice(0, 2);
}

export class GroupNotFoundError extends Error {
  constructor(id: string) {
    super(`群聊不存在：${id}`);
  }
}

/** 重来一轮（重新生成 / 改了重发）：第一句新回复出来之前，存着的聊天一个字不动 */
interface GroupRedo {
  /** 改了重发时你原来那句 */
  original?: ConversationMessage;
  /** 你这一轮说的话；改了重发时最后一句是改过的 */
  round: ConversationMessage[];
  /** 不属于这一轮的聊天（含之后群友自己聊的） */
  rest: ConversationMessage[];
  oldReplies: ConversationMessage[];
  committed: boolean;
}

function planRedo(
  stored: ConversationMessage[],
  req: GroupTurnRequest,
  turns: NonNullable<GroupTurnRequest['userTurns']>,
  editedId: string
): GroupRedo | null {
  const last = turns[turns.length - 1];
  const original = req.editOf ? findEditedMessage(stored, req.editOf) : undefined;
  // 没存过（当时没发出去）：按新消息处理
  if (!original && (!req.regenerate || unsavedTurns([last], stored).length > 0)) return null;

  const lastUserIdx = stored.findLastIndex((m) => m.role === 'user');
  if (!original && unsavedTurns([last], [stored[lastUserIdx]]).length > 0) {
    throw new EditNotAppliedError('EDIT_STALE', '这句话之后又聊过别的，没有重新生成。刷新一下能看到最新的聊天');
  }
  if (lastTurnCreatedBot(stored)) {
    throw new EditNotAppliedError('BOT_CREATED', '这一轮里新建了角色，重来会再建一个，所以没有改动');
  }
  let start = lastUserIdx;
  while (start > 0 && stored[start - 1].role === 'user') start -= 1;
  const oldReplies = repliesToReplace(stored);
  const round = stored.slice(start, lastUserIdx + 1);
  if (original) {
    round[round.length - 1] = {
      ...original,
      id: editedId,
      content: last.content.trim(),
      timestamp: last.timestamp || new Date().toISOString(),
      mode: req.mode,
    };
  }
  return {
    original,
    round,
    rest: [...stored.slice(0, start), ...stored.slice(lastUserIdx + 1).filter((m) => !oldReplies.includes(m))],
    oldReplies,
    committed: false,
  };
}

/** 重试时页面会把已经存过的话再带上来；没带时间的分不清，按新消息算 */
function unsavedTurns<T extends { content: string; timestamp?: string }>(turns: T[], stored: ConversationMessage[]): T[] {
  return turns.filter(
    (t) => !t.timestamp || filterUnsavedUserTurns([{ ...t, content: t.content.trim() || '[图片]' }], stored).length > 0
  );
}

export async function executeGroupTurn(
  req: GroupTurnRequest,
  onEvent?: (event: StreamEvent) => void
): Promise<ConversationMessage[]> {
  const group = await storageRepo.getGroup(req.groupId);
  if (!group) throw new GroupNotFoundError(req.groupId);

  const members = (
    await Promise.all(group.memberSlugs.map((slug) => storageRepo.getPersona(slug)))
  ).filter((p): p is PersonaRecord => Boolean(p));
  const metaBySlug = new Map(members.map((m, i) => [m.slug, botMeta(m, i)]));

  const stored = await storageRepo.getGroupConversation(group.id, 0);
  let history = [...stored];
  const newMessages: ConversationMessage[] = [];
  const baseTs = Date.now();
  let seq = 0;
  const nextId = (suffix: string) => `gmsg_${baseTs}_${seq++}_${suffix}`;

  let triggerText = (req.userText || '').trim();
  let triggerSpeakerName = USER_LABEL;
  let redo: GroupRedo | null = null;
  /** 你这一轮说的话（含之前已经存过的） */
  let round: ConversationMessage[] = [];
  /** 换掉旧的一轮之前先攒着、到时一起写入的 */
  const held: ConversationMessage[] = [];
  let commitEmotion = async () => {};
  const save = async (msg: ConversationMessage) => {
    if (!redo || redo.committed) {
      await storageRepo.appendGroupMessages(group.id, [msg]);
      return;
    }
    redo.committed = true;
    await storageRepo.replaceGroupTurn(
      group.id,
      { userId: redo.original?.id, replyIds: redo.oldReplies.map((m) => m.id) },
      [...held, msg]
    );
    await commitEmotion();
  };

  if (req.kickoff) {
    const master = await storageRepo.getPersona('master-bot');
    const opening = group.topic
      ? `把你们拉进来了，聊聊：${group.topic}`
      : `把你们拉进来了，大家先打个招呼～`;
    const masterMsg: ConversationMessage = {
      id: nextId('master'),
      role: 'assistant',
      content: opening,
      timestamp: new Date().toISOString(),
      fromBot: master ? botMeta(master) : { slug: 'master-bot', name: '主 bot' },
      bursts: [opening],
    };
    newMessages.push(masterMsg);
    await storageRepo.appendGroupMessages(group.id, [masterMsg]);
    history.push(masterMsg);
    onEvent?.({ type: 'message_part', message: masterMsg, index: 0, total: 1, hasMore: true });
    triggerText = opening;
    triggerSpeakerName = masterMsg.fromBot?.name || '主 bot';
  } else {
    const turns = (req.userTurns && req.userTurns.length > 0
      ? req.userTurns
      : [{ content: triggerText, imageUrl: req.imageUrl, timestamp: req.timestamp, quote: undefined }]
    ).filter((t) => (t.content || '').trim() || t.imageUrl);
    if (turns.length === 0) {
      throw new Error('群聊消息不能为空');
    }
    redo = planRedo(stored, req, turns, nextId('user'));
    if (redo) {
      round = redo.round;
      // 你的话放到最后，群友答的是它，而不是后来自己聊起来的那些
      history = [...redo.rest, ...round];
      if (redo.original) {
        held.push(round[round.length - 1]);
        newMessages.push(round[round.length - 1]);
      }
    }
    const fresh = redo ? [] : unsavedTurns(turns, stored);
    for (const t of fresh) {
      const userMsg: ConversationMessage = {
        id: nextId('user'),
        role: 'user',
        content: (t.content || '').trim() || '[图片]',
        timestamp: t.timestamp || new Date().toISOString(),
        imageUrl: t.imageUrl,
        quote: t.quote,
        mode: req.mode,
      };
      newMessages.push(userMsg);
      // 每条一产生就存：你中途切走也不会丢
      await storageRepo.appendGroupMessages(group.id, [userMsg]);
      history.push(userMsg);
    }
    if (!redo) round = history.slice(history.findLastIndex((m) => m.role !== 'user') + 1);
    // 连发的几条一起作为本轮话题，决定谁来接
    triggerText = (redo ? round : turns).map((t) => (t.content || '').trim()).filter(Boolean).join('\n');

    // 群里说「帮我建个 XX 的 bot 叫 X」（可以 @主 bot）：主 bot 直接建好、拉进群，新人先打招呼
    const createIntent = detectCreateBotIntent(triggerText);
    if (createIntent) {
      onEvent?.({ type: 'status', text: `正在给${createIntent.name || '新 Bot'}捏人设...` });
      const { persona: created, card } = await createBotFromIntent(createIntent);
      const memberSlugs = Array.from(new Set([...group.memberSlugs, created.slug]));
      await storageRepo.updateGroup(group.id, { memberSlugs });
      group.memberSlugs = memberSlugs;
      members.push(created);
      metaBySlug.set(created.slug, botMeta(created, members.length - 1));
      const master = await storageRepo.getPersona('master-bot');
      const joinedCard = { ...card, joinedGroupId: group.id };
      const text = createdReplyText(joinedCard, { inGroup: true, autoNamed: !createIntent.name });
      const masterMsg: ConversationMessage = {
        id: nextId('master'),
        role: 'assistant',
        content: text,
        timestamp: new Date().toISOString(),
        fromBot: master ? botMeta(master) : { slug: 'master-bot', name: '主 bot' },
        bursts: [text],
        botCreated: joinedCard,
      };
      newMessages.push(masterMsg);
      await save(masterMsg);
      history.push(masterMsg);
      onEvent?.({ type: 'message_part', message: masterMsg, index: newMessages.length - 1, total: newMessages.length, hasMore: true });
      triggerText = text;
      triggerSpeakerName = masterMsg.fromBot?.name || '主 bot';
    }
  }

  if (members.length === 0) {
    if (redo && !redo.committed) throw new EditNotAppliedError('NO_MEMBERS', '群里现在没有人能回，没有改动');
    await persist(group, newMessages);
    const last = newMessages[newMessages.length - 1];
    onEvent?.({ type: 'done', message: last, messages: newMessages });
    return newMessages;
  }

  const settings = await storageRepo.getSettings();
  const llm = resolveLlmConfig(settings, { model: req.modelId });
  const canCallUpstream = llm.canCall;
  // 没连上模型时，不拿离线话术换掉原来的真回复
  const keepsOld = Boolean(redo?.oldReplies.some((m) => !m.systemTip)) && !redo?.oldReplies.some((m) => m.isDemoMode);
  const realOnly = Boolean(redo) && canCallUpstream && (Boolean(redo?.original) || keepsOld);
  if (redo && !redo.committed && !canCallUpstream && keepsOld) {
    throw new EditNotAppliedError('no_key', redo.original ? keptEditNotice(undefined) : '没连上模型，原来的回复还在，没有改动。');
  }

  // 此刻谁醒着、谁在忙：睡着的人不主动回，忙的人少回
  // 刚被吵醒、最近 15 分钟内说过话的人算醒着，不会一会儿又被当成在睡
  const nowForPresence = req.now ?? new Date();
  const recentlyAwake = recentlyActiveSlugs(stored, nowForPresence);
  const availability = new Map(
    members.map((m) => {
      const a = getPresenceState(m, nowForPresence).availability;
      return [m.slug, a === 'asleep' && recentlyAwake.has(m.slug) ? 'free' : a] as const;
    })
  );
  const availabilityOf = (slug: string) => availability.get(slug) || 'free';

  const sulkingLevelOf = (slug: string) =>
    members.find((m) => m.slug === slug)?.emotionState?.sulking?.level ?? 0;
  const mentionedDirect = !req.kickoff ? findMentionedMembers(triggerText, members) : [];

  // 群主直接 @ 某成员且语气明显踩雷或诚恳顺毛时，轻度回写该角色情绪与好感度，让群聊与单聊心情保持连贯
  // 重新生成时你的话没变，心情已经算过一次
  const emotionWrites: Array<() => Promise<unknown>> = [];
  if (mentionedDirect.length > 0 && triggerText.trim() && (!redo || redo.original)) {
    for (const mentioned of mentionedDirect) {
      const turnRes = evolveTurnEmotion(mentioned, triggerText, mentioned.defaultMode, nowForPresence);
      const changedSulking =
        Boolean(turnRes.snapshot.sulking) !== Boolean(mentioned.emotionState?.sulking) ||
        turnRes.sulkingTransition.justResolved ||
        Boolean(turnRes.sulkingTransition.boundaryHitReason);
      if (changedSulking) {
        mentioned.emotionState = turnRes.snapshot;
        mentioned.intimacy = turnRes.intimacy.intimacy;
        mentioned.relationship = turnRes.intimacy.relationship;
        emotionWrites.push(() =>
          storageRepo.updateEmotionAndIntimacy(
            mentioned.slug,
            turnRes.snapshot,
            turnRes.intimacy.intimacy,
            turnRes.intimacy.relationship
          )
        );
      }
    }
  }
  const writeEmotion = async () => {
    for (const write of emotionWrites) await write();
  };
  // 改了重发没成功时，心情也不变
  if (redo && !redo.committed) commitEmotion = writeEmotion;
  else await writeEmotion();

  const picked = req.kickoff
    ? pickSpeakers({ text: '大家', members, history, maxSpeakers: Math.min(3, members.length) })
    : pickSpeakers({ text: triggerText, members, history, availabilityOf, sulkingLevelOf });
  // 你引用了谁的话、又没另外点名：由 TA 先接
  const quotedId = req.kickoff ? undefined : (redo ? round : req.userTurns)?.findLast((t) => t.quote)?.quote?.id;
  const quotedSlug = quotedId && history.find((m) => m.id === quotedId)?.fromBot?.slug;
  const quoted = mentionedDirect.length === 0 && members.find((m) => m.slug === quotedSlug);
  const speakers = quoted
    ? [quoted, ...picked.filter((m) => m.slug !== quoted.slug)].slice(0, Math.max(1, picked.length))
    : picked;

  // 喊了所有人、却有人睡着没回：在群里留一条灰色提示，免得像被无视（近期已提示过就不重复）
  // 点名了具体的人（@夏柚 @鹿汐 你们两个呢）就不算喊所有人，不提示
  if (
    !req.kickoff &&
    triggerText &&
    addressesEveryone(triggerText) &&
    findMentionedMembers(triggerText, members).length === 0
  ) {
    const sleeping = members.filter(
      (m) => availabilityOf(m.slug) === 'asleep' && !speakers.some((s) => s.slug === m.slug)
    );
    const tipText = buildSleepingTip(sleeping.map((m) => m.name));
    if (tipText && !history.slice(-12).some((m) => m.systemTip && m.content === tipText)) {
      const tip: ConversationMessage = {
        id: nextId('tip'),
        role: 'assistant',
        content: tipText,
        timestamp: new Date().toISOString(),
        systemTip: true,
      };
      newMessages.push(tip);
      if (redo && !redo.committed) held.push(tip);
      else await save(tip);
      history.push(tip);
      onEvent?.({ type: 'message_part', message: tip, index: newMessages.length - 1, total: newMessages.length, hasMore: true });
    }
  }

  const spokenThisRound: string[] = [];
  // 一轮最多一张照片 / 表情包，避免每个人都刷图
  let visualUsed = false;
  const queue: Array<{
    persona: PersonaRecord;
    replyTo?: { name: string; text: string; id?: string };
    isReaction: boolean;
    chainDepth: number;
  }> =
    speakers.map((p) => ({ persona: p, isReaction: false, chainDepth: 0 }));
  const maxTurns = speakers.length + GROUP_MAX_BOT_CHAIN;
  let turnsDone = 0;
  let degradedNotified = false;
  let failure: { reason: string; message: string } | undefined;

  // 你提到以前的事：只翻这个群自己的记录，单聊里的私事不带进来
  const recallDirective =
    canCallUpstream && !req.kickoff ? await buildGroupRecall(group.id, triggerText, quotedId, nowForPresence) : '';

  const stopped = () => Boolean(req.signal?.aborted);
  while (queue.length > 0 && turnsDone < maxTurns && !stopped()) {
    const item = queue.shift()!;
    const { persona } = item;
    const meta = metaBySlug.get(persona.slug) || botMeta(persona);
    onEvent?.({ type: 'status', text: `${persona.name} 正在输入...` });
    let memberMedia: MediaCard[] = [];

    const bursts = await generateMemberReply({
      group,
      persona,
      members,
      history,
      canCallUpstream,
      req,
      replyTo: item.replyTo,
      isReaction: item.isReaction,
      triggerText: item.replyTo?.text || triggerText,
      triggerSpeakerName: item.replyTo?.name || triggerSpeakerName,
      thisRoundIds: [...round, ...newMessages].map((m) => m.id),
      noOffline: realOnly,
      // 接群友的话时不带：那是在回应群友，不是在答你的问题
      extraDirective: item.isReaction ? undefined : recallDirective,
      onMedia: (cards) => {
        memberMedia = cards;
      },
      // 每个成员都会各自失败一次，同一轮只提示一次
      onDegraded: (info) => {
        if (info.reason === 'aborted') return;
        failure ??= info;
        // 重来一轮时不用离线话术顶替，要不要提示等大家都试过再说
        if (degradedNotified || realOnly) return;
        degradedNotified = true;
        onEvent?.({ type: 'degraded', ...info });
      },
    });
    if (stopped()) break;
    if (realOnly && bursts.length === 0) continue;
    const roundCards = !visualUsed && canCallUpstream && memberMedia.length > 0 ? memberMedia.slice(0, 1) : [];
    if (roundCards.length > 0) visualUsed = true;

    // 接的不是紧挨着的上一条时，像微信一样引用那条
    const lastInHistory = history[history.length - 1];
    const quote =
      item.replyTo?.id && lastInHistory && lastInHistory.id !== item.replyTo.id
        ? { id: item.replyTo.id, name: item.replyTo.name, text: item.replyTo.text.slice(0, 40) }
        : undefined;
    let lastMsgId = '';

    for (let i = 0; i < bursts.length; i += 1) {
      const text = bursts[i];
      const cardsHere = i === bursts.length - 1 && roundCards.length > 0 ? roundCards : undefined;
      // 没字的气泡只用来挂表情包；这轮图片名额已被别人用掉时就不发
      if (!text.trim() && !cardsHere) continue;
      await sleep(
        computeRealisticTypingDelayMs(text, turnsDone === 0 && i === 0 ? 0 : 1),
        req.shouldSkipDelays
      );
      if (stopped()) break;
      const msg: ConversationMessage = {
        id: nextId(persona.slug),
        role: 'assistant',
        content: text,
        timestamp: new Date().toISOString(),
        fromBot: meta,
        mode: persona.defaultMode,
        bursts: [text],
        quote: i === 0 ? quote : undefined,
        // 照片 / 表情包挂在这位成员的最后一条气泡上
        mediaCards: cardsHere,
        isDemoMode: canCallUpstream ? undefined : true,
      };
      lastMsgId = msg.id;
      newMessages.push(msg);
      // 每条一产生就存：你中途切走也不会丢
      await save(msg);
      history.push(msg);
      onEvent?.({
        type: 'message_part',
        message: msg,
        index: newMessages.length - 1,
        total: newMessages.length,
        hasMore: true,
      });
    }
    spokenThisRound.push(persona.slug);
    turnsDone += 1;

    // 角色之间顺势接话（被点名必接，否则小概率插话），连锁轮数有上限
    const lastText = bursts.join(' ');
    const reactor = pickReactor({
      lastSpeakerSlug: persona.slug,
      lastText,
      members: members.filter(
        (m) => !queue.some((q) => q.persona.slug === m.slug) && availabilityOf(m.slug) !== 'asleep'
      ),
      spokenThisRound,
      chainDepth: item.chainDepth,
    });
    if (reactor && lastText) {
      queue.push({
        persona: reactor,
        replyTo: { name: persona.name, text: lastText, id: lastMsgId },
        isReaction: true,
        chainDepth: item.chainDepth + 1,
      });
    }
  }

  if (redo && !redo.committed) {
    if (stopped()) throw new TurnStoppedError();
    const { reason, message } = failure ?? { reason: 'upstream_error', message: '' };
    if (redo.original) throw new EditNotAppliedError(reason, keptEditNotice(message));
    onEvent?.({
      type: 'degraded',
      reason: reason as DegradedReason,
      message: message ? keptReplyNotice(message) : '这次没人接上话，原来的回复还在，没有改动。',
    });
    return [];
  }

  // 偶尔有个醒着、这轮没说话的人只丢一句「+1 / 哈哈哈」，不调用模型
  const quiet = members.filter(
    (m) => !spokenThisRound.includes(m.slug) && availabilityOf(m.slug) === 'free'
  );
  if (!stopped() && !req.kickoff && quiet.length > 0 && Math.random() < (req.reactionChance ?? 0.2)) {
    const reactor = quiet[Math.floor(Math.random() * quiet.length) % quiet.length];
    const text = QUICK_REACTIONS[Math.floor(Math.random() * QUICK_REACTIONS.length) % QUICK_REACTIONS.length];
    await sleep(800 + Math.random() * 1500, req.shouldSkipDelays);
    if (stopped()) {
      await persist(group, newMessages);
      throw new TurnStoppedError();
    }
    const msg: ConversationMessage = {
      id: nextId(reactor.slug),
      role: 'assistant',
      content: text,
      timestamp: new Date().toISOString(),
      fromBot: metaBySlug.get(reactor.slug) || botMeta(reactor),
      bursts: [text],
    };
    newMessages.push(msg);
    await save(msg);
    history.push(msg);
    onEvent?.({ type: 'message_part', message: msg, index: newMessages.length - 1, total: newMessages.length, hasMore: true });
  }

  await persist(group, newMessages);
  void refreshGroupMemory(group.id, llm).catch(() => {});
  if (stopped()) throw new TurnStoppedError();
  const last = newMessages[newMessages.length - 1];
  onEvent?.({ type: 'done', message: last, messages: newMessages });
  return newMessages;
}

/** 从群聊完整记录里找相关往事；翻不了就当没有，不影响回复 */
async function buildGroupRecall(groupId: string, query: string, quotedId: string | undefined, now: Date): Promise<string> {
  if (!worthRecalling(query, quotedId)) return '';
  try {
    const all = (await storageRepo.getFullGroupConversation(groupId)).filter((m) => !m.systemTip);
    return buildRecallDirective(
      recallEpisodes(all, query, { skipLast: TRANSCRIPT_WINDOW, now, quotedId }),
      '群友',
      now,
      USER_LABEL
    );
  } catch (err) {
    console.warn(`[recall] 群 ${groupId} 的往事没翻成：`, err);
    return '';
  }
}

/** 消息已逐条存过，这里只更新群的最后一条与开场状态 */
async function persist(group: GroupChat, newMessages: ConversationMessage[]): Promise<void> {
  if (newMessages.length === 0) return;
  const last = newMessages[newMessages.length - 1];
  const prefix = last.fromBot?.name ? `${last.fromBot.name}：` : '';
  await storageRepo.updateGroup(group.id, {
    pendingKickoff: false,
    lastMessage: `${prefix}${messagePreviewText(last)}`.slice(0, 60),
  });
}

export async function generateMemberReply(params: {
  group: GroupChat;
  persona: PersonaRecord;
  members: PersonaRecord[];
  history: ConversationMessage[];
  canCallUpstream: boolean;
  req: GroupTurnRequest;
  replyTo?: { name: string; text: string };
  isReaction: boolean;
  triggerText: string;
  triggerSpeakerName: string;
  /** 本轮已产生的消息 id（用来认出群友刚发的气泡） */
  thisRoundIds: string[];
  /** 按这个时刻的作息说话（补聊用） */
  presenceAt?: string;
  /** 额外场景说明（如自发闲聊的起头要求） */
  extraDirective?: string;
  /** 离线时直接使用的话术（自发闲聊起头用） */
  offlineOverride?: () => string[];
  /** 没连上模型时返回空，不用离线话术顶替（重来一轮、原来有真回复时） */
  noOffline?: boolean;
  /** 拿到这位成员这次想发的照片 / 表情包卡片 */
  onMedia?: (cards: MediaCard[]) => void;
  onDegraded?: ChatTurnRequest['onDegraded'];
}): Promise<string[]> {
  const { group, persona, members, history, canCallUpstream, req } = params;
  const peers = collectGroupPeerBubbles(history, persona.slug, params.thisRoundIds);
  const roundOpeners = collectRoundOpeners(peers);
  const dedupeFirst = (bursts: string[]): string[] =>
    bursts.length === 0 ? bursts : [stripEchoedOpener(bursts[0], roundOpeners), ...bursts.slice(1)];

  const offline = () =>
    params.noOffline ? [] : params.offlineOverride ? dedupeFirst(params.offlineOverride()) : dedupeFirst(synthesizeGroupFallbackReply({
      speaker: {
        slug: persona.slug,
        name: persona.name,
        defaultMode: persona.defaultMode,
        profile: persona.profile,
      },
      triggerText: params.triggerText,
      triggerSpeakerName: params.triggerSpeakerName,
      isReaction: params.isReaction,
      isKickoff: Boolean(req.kickoff) && !params.isReaction,
      topic: group.topic,
      seed: hashSeed(`${history.length}:${persona.slug}`),
      avoidOpeners: roundOpeners,
    }));

  if (!canCallUpstream) return offline();

  try {
    const otherMembers = members.filter((m) => m.slug !== persona.slug);
    const directive = buildGroupSystemDirective({
      groupName: group.name,
      topic: group.topic,
      speakerName: persona.name,
      otherMemberNames: otherMembers.map((m) => m.name),
      replyTo: params.replyTo,
      isKickoff: Boolean(req.kickoff) && !params.isReaction,
      peerRelationsHint: buildPeerRelationsDirective(persona, otherMembers),
    });
    const transcript = buildGroupTranscriptForSpeaker(history, persona.slug, {
      userName: USER_LABEL,
    });
    // 群主这一轮发了图：把最近那张作为真实图片附给模型，让成员真的看见并接话
    const roundIds = new Set(params.thisRoundIds);
    const roundImage = [...history].reverse().find((m) => m.role === 'user' && m.imageUrl && roundIds.has(m.id))?.imageUrl;
    const result = await executeGrokChatTurn({
      slug: persona.slug,
      messages: transcript.map((t, i) => ({
        ...t,
        timestamp: new Date().toISOString(),
        imageUrl: roundImage && i === transcript.length - 1 && t.role === 'user' ? roundImage : undefined,
      })),
      mode: persona.defaultMode,
      thinkMode: false,
      deepSearch: false,
      requestPhoto: false,
      requestSticker: false,
      modelId: req.modelId,
      skipPersistence: true,
      signal: req.signal,
      presenceAt: params.presenceAt,
      onDegraded: params.onDegraded,
      extraSystemPrompt: [
        directive,
        buildGroupAntiEchoDirective({ peers }),
        roundImage ? '- 群主刚在群里发了一张图片（已附上）：先就图里的具体内容说点什么，别假装没看到。' : '',
        buildGroupMemoryDirective(await storageRepo.getGroupMemory(group.id)),
        params.extraDirective || '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });
    if (result.isDemoMode) {
      console.warn(`[group] ${persona.slug} 模型未返回有效回复，${params.noOffline ? '这次跳过' : '改用离线群聊话术'}`);
      return offline();
    }
    const bursts = normalizeGroupBursts(result.bursts, result.content, persona.name);
    const visual = (result.mediaCards || []).filter((c) => c.type === 'photo' || c.type === 'sticker');
    if (visual.length > 0) params.onMedia?.(visual);
    if (bursts.length > 0) return dedupeFirst(bursts);
    // 只发了图：照片配一句短话，表情包不配字
    return visual.length > 0 ? mediaOnlyBursts(visual, `${persona.slug}:${params.triggerText || ''}`) : offline();
  } catch (err) {
    // 你点了「停止」：外层会直接收尾，不用离线话术顶替
    if (err instanceof TurnStoppedError) return [];
    console.warn(`[group] ${persona.slug} 生成失败，${params.noOffline ? '这次跳过' : '改用离线群聊话术'}：`, err);
    return offline();
  }
}
