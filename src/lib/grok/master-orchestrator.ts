import { keptEditNotice, keptReplyNotice } from '@/lib/llm/upstream-error';
import { withQuoteContext } from '@/lib/chat/quote';
import { EditNotAppliedError, findEditedMessage } from '@/lib/chat/edit-turn';
import {
  ChatTurnRequest,
  executeGrokChatTurn,
  repliesToReplace,
  StreamEvent,
} from '@/lib/grok/stream-orchestrator';
import { throwIfStopped } from '@/lib/chat/turn-stop';
import { getMascotConfigForPersona } from '@/components/workspace/mascot-palette';
import { detectGroupIntent } from '@/lib/group/director';
import { createBotFromIntent, createdReplyText } from '@/lib/persona/chat-create';
import { isReminderRequest } from '@/lib/persona/dates';
import { detectCreateBotIntent } from '@/lib/persona/create-intent';
import { storageRepo } from '@/lib/storage/repository';
import {
  ConversationMessage,
  InterBotReport,
  PersonaSummary,
} from '@/lib/storage/types';

function selectSubBotsForPrompt(
  prompt: string,
  subBots: PersonaSummary[]
): PersonaSummary[] {
  if (subBots.length === 0) return [];

  const lower = prompt.toLowerCase();
  const explicitMatches = subBots.filter((bot) => {
    const tokens = [
      bot.name,
      bot.slug,
      bot.name.split(/\s+/)[0],
      bot.profile.occupation || '',
      ...(bot.profile.personalityTags || []),
    ]
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 2);
    return tokens.some((tok) => lower.includes(tok));
  });

  if (explicitMatches.length >= 2) {
    return explicitMatches.slice(0, 3);
  }

  if (explicitMatches.length === 1) {
    const rest = subBots.filter((b) => b.slug !== explicitMatches[0].slug);
    const wantsAll = /(所有|全部|大家|协同|汇总|一起|三个|几个|bot)/i.test(prompt);
    if (wantsAll && rest.length > 0) {
      return [explicitMatches[0], ...rest.slice(0, 2)];
    }
    return explicitMatches;
  }

  // Default: dispatch to up to 3 active sub-bots to collaborate & report back
  return subBots.slice(0, Math.min(3, subBots.length));
}

export async function executeMasterBotTurn(
  req: ChatTurnRequest,
  onEvent?: (event: StreamEvent) => void
): Promise<ConversationMessage> {
  const master = await storageRepo.getPersona('master-bot');
  const allPersonas = await storageRepo.listPersonas();
  const subBots = allPersonas.filter((p) => !p.isMaster && p.slug !== 'master-bot');

  const lastUserMsgObj = req.messages[req.messages.length - 1] || {
    role: 'user' as const,
    content: '',
  };
  const lastUserText = lastUserMsgObj.content || '';

  // 重试：这句话（内容和时间都相同）已经存过，就不再存一遍，新回复写入时换掉旧的
  const stored = await storageRepo.getConversation('master-bot', 0);
  const lastStoredUser = stored.findLast((m) => m.role === 'user');
  // 改了重发：新回复写入时才换掉原话和旧回复
  const original = req.editOf ? findEditedMessage(stored, req.editOf) : undefined;
  const isRetry =
    !original &&
    Boolean(lastUserMsgObj.timestamp) &&
    lastStoredUser?.timestamp === lastUserMsgObj.timestamp &&
    lastStoredUser?.content === lastUserText;
  const oldReplies = isRetry ? repliesToReplace(stored) : [];
  const saveTurn = (userRecord: ConversationMessage, reply: ConversationMessage) =>
    isRetry
      ? storageRepo.replaceReplies('master-bot', oldReplies.map((m) => m.id), [reply])
      : original
        ? storageRepo.replaceTurn(
            'master-bot',
            { userId: original.id, replyIds: repliesToReplace(stored).map((m) => m.id) },
            [
              {
                ...userRecord,
                imageUrl: original.imageUrl,
                quote: original.quote,
                ...(original.favoritedAt ? { favoritedAt: original.favoritedAt } : {}),
                ...(original.photoNote === undefined ? {} : { photoNote: original.photoNote }),
              },
              reply,
            ]
          )
        : storageRepo.appendMessages('master-bot', [userRecord, reply]);
  const resendExisting = (reply: ConversationMessage) => {
    onEvent?.({ type: 'message_part', message: reply, index: 0, total: 1, hasMore: false });
    onEvent?.({ type: 'done', message: reply, messages: [reply] });
    return reply;
  };

  // 「拉个群聊聊 X」：建群并在主频道留下入群卡片，而不是派活汇总
  const groupIntent = detectGroupIntent(lastUserText, subBots);
  if (groupIntent && groupIntent.members.length >= 2) {
    // 上次已经建好、群还在：直接沿用，不再建第二个
    const made = oldReplies.find((m) => m.groupInvite);
    if (made?.groupInvite && (await storageRepo.getGroup(made.groupInvite.groupId))) {
      return resendExisting(made);
    }
    const group = await storageRepo.createGroup({
      name: groupIntent.name,
      memberSlugs: groupIntent.members.map((m) => m.slug),
      topic: groupIntent.topic,
    });
    const memberNames = groupIntent.members.map((m) => m.name);
    const content = groupIntent.topic
      ? `群建好了，拉了${memberNames.join('、')}进来，话题就聊「${groupIntent.topic}」，点下面进群`
      : `群建好了，拉了${memberNames.join('、')}进来，点下面进群`;
    const nowIso = new Date().toISOString();
    const userRecord: ConversationMessage = {
      id: `msg_${Date.now()}_user`,
      role: 'user',
      content: lastUserText,
      timestamp: lastUserMsgObj.timestamp || nowIso,
      imageUrl: lastUserMsgObj.imageUrl,
      quote: lastUserMsgObj.quote,
    };
    const reply: ConversationMessage = {
      id: `msg_${Date.now()}_master_group`,
      role: 'assistant',
      content,
      timestamp: nowIso,
      bursts: [content],
      groupInvite: {
        groupId: group.id,
        name: group.name,
        memberNames,
        topic: group.topic,
      },
    };
    await saveTurn(userRecord, reply);
    onEvent?.({ type: 'message_part', message: reply, index: 0, total: 1, hasMore: false });
    onEvent?.({ type: 'done', message: reply, messages: [reply] });
    return reply;
  }

  // 「帮我建一个 XX 的 bot，叫 X」：直接建好，并在主频道留一张新 Bot 卡片
  const createIntent = detectCreateBotIntent(lastUserText);
  if (createIntent) {
    const made = oldReplies.find((m) => m.botCreated);
    if (made?.botCreated && (await storageRepo.getPersona(made.botCreated.slug))) {
      return resendExisting(made);
    }
    onEvent?.({ type: 'status', text: `正在给${createIntent.name || '新 Bot'}捏人设...` });
    const { card } = await createBotFromIntent(createIntent);
    const content = createdReplyText(card, { autoNamed: !createIntent.name });
    const nowIso = new Date().toISOString();
    const userRecord: ConversationMessage = {
      id: `msg_${Date.now()}_user`,
      role: 'user',
      content: lastUserText,
      timestamp: lastUserMsgObj.timestamp || nowIso,
      imageUrl: lastUserMsgObj.imageUrl,
      quote: lastUserMsgObj.quote,
    };
    const reply: ConversationMessage = {
      id: `msg_${Date.now()}_master_create`,
      role: 'assistant',
      content,
      timestamp: nowIso,
      bursts: [content],
      botCreated: card,
    };
    await saveTurn(userRecord, reply);
    onEvent?.({ type: 'message_part', message: reply, index: 0, total: 1, hasMore: false });
    onEvent?.({ type: 'done', message: reply, messages: [reply] });
    return reply;
  }

  // 「提醒我…」由主控自己记，不派给别的 Bot
  const targets = isReminderRequest(lastUserText) ? [] : selectSubBotsForPrompt(lastUserText, subBots);

  if (targets.length === 0) {
    return executeGrokChatTurn({ ...req, slug: 'master-bot' }, onEvent);
  }

  const startMs = Date.now();
  const targetNames = targets.map((b) => b.name).join('、');
  onEvent?.({
    type: 'status',
    text: `正在调度 ${targets.length} 个 Bot (${targetNames})...`,
  });

  if (req.thinkMode !== false) {
    const initialThought = `收到主控指令，准备分派给 ${targets.length} 个专业子 Bot 并行处理：${targetNames}。`;
    onEvent?.({
      type: 'thought',
      delta: initialThought,
      fullThought: initialThought,
      durationMs: 250,
    });
  }

  const reports: InterBotReport[] = [];
  let completedCount = 0;
  /** 真正由模型写出来的汇报数（离线话术与报错不算） */
  let liveCount = 0;
  let degraded: Parameters<NonNullable<ChatTurnRequest['onDegraded']>>[0] | undefined;

  await Promise.all(
    targets.map(async (bot, idx) => {
      const mascot = getMascotConfigForPersona(bot.slug, bot.profile, idx);
      try {
        const subResult = await executeGrokChatTurn({
          slug: bot.slug,
          messages: [
            {
              role: 'user',
              content: `[来自主控 Bot「${master?.name || '猫咪的bot'}」的任务分派]\n${withQuoteContext(lastUserMsgObj)}\n\n请用你的专业视角给出简洁、可核查的核心发现（2~4句即可）。`,
              // 沿用你这句话的时间：重试派活时子 Bot 能认出是同一个任务，不会重复记一遍
              timestamp: lastUserMsgObj.timestamp || new Date().toISOString(),
            },
          ],
          regenerate: isRetry,
          mode: req.mode || bot.defaultMode || 'analytical',
          thinkMode: false,
          deepSearch: Boolean(req.deepSearch),
          requestPhoto: false,
          modelId: req.modelId,
          signal: req.signal,
          onDegraded: (info) => {
            degraded ??= info;
          },
        });

        completedCount += 1;
        if (!subResult.isDemoMode) liveCount += 1;
        onEvent?.({
          type: 'status',
          text: `${bot.name} 已回传结果 (${completedCount}/${targets.length})...`,
        });

        reports.push({
          slug: bot.slug,
          name: bot.name,
          shape: mascot.shape,
          color: mascot.color,
          summary: subResult.content.replace(/\s+/g, ' ').trim(),
          timestamp: subResult.timestamp,
        });
      } catch (err) {
        completedCount += 1;
        const msg = err instanceof Error ? err.message : '执行异常';
        reports.push({
          slug: bot.slug,
          name: bot.name,
          shape: mascot.shape,
          color: mascot.color,
          summary: `执行受阻（${msg}），已标记待重查。`,
          timestamp: new Date().toISOString(),
        });
      }
    })
  );

  if (req.signal?.aborted) {
    // 你点了「停止」：只留下你说的话，不写半截汇总
    if (!isRetry && !original) {
      await storageRepo.appendMessages('master-bot', [
        {
          id: `msg_${startMs}_user`,
          role: 'user',
          content: lastUserText,
          timestamp: lastUserMsgObj.timestamp || new Date(startMs).toISOString(),
          imageUrl: lastUserMsgObj.imageUrl,
          quote: lastUserMsgObj.quote,
          mode: req.mode || 'analytical',
        },
      ]);
    }
    throwIfStopped(req.signal);
  }

  // 重试时一个助手都没连上模型：保留原来的汇总，不拿离线话术换掉它
  const previousSummary = oldReplies.find((m) => m.interBotReports?.length);

  if (original && liveCount === 0 && degraded) {
    throw new EditNotAppliedError(degraded.reason, keptEditNotice(degraded.message));
  }

  // 一个助手都没连上模型：说清楚原因，否则看起来像什么都没发生
  if (liveCount === 0 && degraded) {
    onEvent?.({
      type: 'degraded',
      ...degraded,
      message: previousSummary ? keptReplyNotice(degraded.message) : degraded.message,
    });
  }

  if (liveCount === 0 && previousSummary) return resendExisting(previousSummary);

  onEvent?.({
    type: 'status',
    text: `正在汇总 ${reports.length} 个 Bot 的汇报...`,
  });

  const summaryLines = reports.map((r) => {
    const snippet = r.summary.length > 92 ? `${r.summary.slice(0, 92)}...` : r.summary;
    return `- **${r.name}**：${snippet}`;
  });

  const masterReply = [
    `${reports.length} 个助手已交回本轮执行结果，完整明细与待核验项已归档记录：`,
    '',
    ...summaryLines,
    '',
    `如需让某位助手继续深挖，直接点击上方「${reports.length} 个 Bot」查看往来详情，或在对应 Bot 频道继续追问。`,
  ].join('\n');

  const durationMs = Math.max(480, Date.now() - startMs);
  if (req.thinkMode !== false) {
    const fullThought = `已分派任务给 ${targetNames}，累计收到 ${reports.length} 条跨 Bot 汇报，完成第一阶段交叉汇总（耗时 ${(durationMs / 1000).toFixed(1)}s）。`;
    onEvent?.({
      type: 'thought',
      delta: '',
      fullThought,
      durationMs,
    });
  }

  const bursts = masterReply.split('\n\n').filter(Boolean);
  const step = Math.max(10, Math.ceil(masterReply.length / 8));
  let acc = '';
  for (let i = 0; i < masterReply.length; i += step) {
    const delta = masterReply.slice(i, i + step);
    acc += delta;
    onEvent?.({
      type: 'reply',
      delta,
      fullReply: acc,
      bursts,
      mediaCards: [],
      isDemoMode: false,
    });
  }

  const assistantMessage: ConversationMessage = {
    id: `msg_${Date.now()}_master`,
    role: 'assistant',
    content: masterReply,
    timestamp: new Date().toISOString(),
    thought:
      req.thinkMode !== false
        ? `已协同 ${targetNames} 完成任务分发与跨 Bot 结果归档。`
        : undefined,
    thoughtDurationMs: req.thinkMode !== false ? durationMs : undefined,
    interBotReports: reports,
    mode: req.mode || master?.defaultMode || 'analytical',
    bursts,
    isDemoMode: false,
  };

  const userMessageRecord: ConversationMessage = {
    id: `msg_${Date.now()}_user`,
    role: 'user',
    content: lastUserText,
    timestamp: lastUserMsgObj.timestamp || new Date().toISOString(),
    imageUrl: lastUserMsgObj.imageUrl,
    quote: lastUserMsgObj.quote,
    mode: req.mode || 'analytical',
  };

  await saveTurn(userMessageRecord, assistantMessage);

  onEvent?.({
    type: 'done',
    message: assistantMessage,
  });

  return assistantMessage;
}
