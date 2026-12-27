import { chatCompletion, parseJsonFromLlmOutput, resolveLlmConfig } from '@/lib/llm/client';
import {
  autoPersistTurnMemory,
  extractMemorableFacts,
} from '@/lib/persona/auto-memory';
import { analyzeUserChatStyle } from '@/lib/persona/style-loop';
import { evaluateLastTurn } from '@/lib/persona/feedback-signals';
import { buildForgottenHint, isForgotten, parseMemoryItems } from '@/lib/persona/memory-items';
import {
  isCovered,
  isSupplied,
  memoriesWithEvidence,
  missedVitalFacts,
  sourceOfFact,
  sourceOfQuote,
  VITAL_KINDS,
  type EvidencedMemory,
} from '@/lib/persona/memory-evidence';
import {
  addMemoryWithRetention,
  archiveExpiredSchedules,
  getAutoMemoryLines,
  recordRecall,
} from '@/lib/persona/memory-lifecycle';
import {
  extractAppearanceHintFromConversation,
  mergeAppearanceAnchorUpdate,
} from '@/lib/persona/appearance-evolution';
import { maybeAutoPublishMoment } from '@/lib/persona/moments';
import {
  applySmoothTraitDeltas,
  heuristicTraits,
  NumericTraitKey,
} from '@/lib/persona/traits';
import {
  extractHeuristicUserImpression,
  mergeUserImpression,
} from '@/lib/persona/user-impression';
import { admitCandidates, applyTurnQuality, TrialTransition } from '@/lib/persona/trial';
import {
  ensurePersonaSpec,
  LEARNED_HABITS_HEADING,
  STYLE_LOOP_HEADING,
  type MemorySource,
  type UserImpression,
} from '@/lib/persona/spec';
import { runInBackground } from '@/lib/usage/usage-log';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage, PersonaEvolutionState, PersonaRecord, SnapshotKind } from '@/lib/storage/types';

export { LEARNED_HABITS_HEADING, STYLE_LOOP_HEADING };

export interface EvolutionResult {
  evolved: boolean;
  snapshotId?: string;
  addedMemories: string[];
  addedHabits: string[];
  addedStyleRules: string[];
  addedPersonalityTags?: string[];
  updatedTraits?: string[];
  updatedAppearanceAnchor?: string;
  prunedSchedules: number;
  usedLLM: boolean;
  /** 被护栏或冲突消解拒绝的候选规则 */
  rejectedRules?: Array<{ text: string; reason: string }>;
  summary: string;
  persona?: PersonaRecord;
}

function mergePersonaSectionEntries(
  personaMd: string,
  heading: string,
  entries: string[],
  maxEntries: number,
  dateLabel = new Date().toLocaleDateString('zh-CN')
): { updated: boolean; addedCount: number; addedItems: string[]; personaMd: string } {
  const cleanedIncoming = entries
    .map((h) => h.replace(/\s+/g, ' ').trim())
    .filter((h) => h.length >= 3 && h.length <= 120);

  if (cleanedIncoming.length === 0) {
    return { updated: false, addedCount: 0, addedItems: [], personaMd };
  }

  let working = (personaMd || '').trimEnd();
  let existingSectionLines: string[] = [];

  if (working.includes(heading)) {
    const idx = working.indexOf(heading);
    const after = working.slice(idx + heading.length);
    const nextHeadingMatch = after.match(/\n##\s+/);
    const body = nextHeadingMatch ? after.slice(0, nextHeadingMatch.index) : after;
    existingSectionLines = body
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  }

  const newEntries: string[] = [];
  const addedItems: string[] = [];
  for (const item of cleanedIncoming) {
    const core = item.replace(/^[-*]\s*/, '').replace(/^\[[^\]]+\]\s*/, '').trim();
    const alreadyExists =
      existingSectionLines.some((line) => line.includes(core)) ||
      newEntries.some((line) => line.includes(core));
    if (!alreadyExists && core.length >= 3) {
      newEntries.push(`- [${dateLabel}] ${core}`);
      addedItems.push(core);
    }
  }

  if (newEntries.length === 0) {
    return { updated: false, addedCount: 0, addedItems: [], personaMd };
  }

  const mergedLines = [...existingSectionLines, ...newEntries].slice(-maxEntries);
  const sectionBlock = `${heading}\n${mergedLines.join('\n')}\n`;

  if (working.includes(heading)) {
    const idx = working.indexOf(heading);
    const before = working.slice(0, idx).trimEnd();
    const after = working.slice(idx + heading.length);
    const nextHeadingMatch = after.match(/\n##\s+/);
    const rest = nextHeadingMatch ? after.slice(nextHeadingMatch.index).trimStart() : '';

    working = [before, sectionBlock.trimEnd(), rest].filter(Boolean).join('\n\n') + '\n';
  } else if (working.includes('## Correction 记录')) {
    const corrIdx = working.indexOf('## Correction 记录');
    const before = working.slice(0, corrIdx).trimEnd();
    const rest = working.slice(corrIdx).trimStart();
    working = [before, sectionBlock.trimEnd(), rest].filter(Boolean).join('\n\n') + '\n';
  } else {
    working = working ? `${working}\n\n${sectionBlock}` : sectionBlock;
  }

  return {
    updated: true,
    addedCount: newEntries.length,
    addedItems,
    personaMd: working,
  };
}

/**
 * 仅在独立「## 6. 相处中习得的习惯与偏好」小节内增量追加习惯，绝不覆写原始五层人设（Layers 0-5）
 */
export function mergeLearnedHabitsIntoPersona(
  personaMd: string,
  habits: string[],
  dateLabel = new Date().toLocaleDateString('zh-CN')
): { updated: boolean; addedCount: number; personaMd: string } {
  const res = mergePersonaSectionEntries(
    personaMd,
    LEARNED_HABITS_HEADING,
    habits,
    20,
    dateLabel
  );
  return {
    updated: res.updated,
    addedCount: res.addedCount,
    personaMd: res.personaMd,
  };
}

/**
 * 仅在独立「## 7. 对话方式自学习循环 (Style Loop)」小节内沉淀口语/emoji/节奏迭代规则，不破坏 Layers 0-5
 */
export function mergeStyleLoopIntoPersona(
  personaMd: string,
  styleRules: string[],
  dateLabel = new Date().toLocaleDateString('zh-CN')
): { updated: boolean; addedCount: number; addedItems: string[]; personaMd: string } {
  return mergePersonaSectionEntries(
    personaMd,
    STYLE_LOOP_HEADING,
    styleRules,
    12,
    dateLabel
  );
}

/**
 * 清理超过 7 天的一次性相对时间日程（如“明天/后天/今晚”），保留长期偏好与近况事实
 */
export function pruneExpiredScheduleLines(
  memoriesMd: string,
  now = new Date()
): { prunedCount: number; memoriesMd: string } {
  const lines = (memoriesMd || '').split('\n');
  let prunedCount = 0;
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  const kept = lines.filter((line) => {
    const dateMatch = line.match(/^-\s*\[(\d{4})[/\-](\d{1,2})[/\-](\d{1,2})\]\s*(.+)$/);
    if (!dateMatch) return true;

    const [, y, m, d, body] = dateMatch;
    const isOneOffSchedule =
      body.includes('近期日程') &&
      /(?:明天|后天|大后天|今晚|今早|待会|这周末)/.test(body);
    if (!isOneOffSchedule) return true;

    const entryDate = new Date(Number(y), Number(m) - 1, Number(d));
    if (Number.isNaN(entryDate.getTime())) return true;

    if (now.getTime() - entryDate.getTime() > sevenDaysMs) {
      prunedCount += 1;
      return false;
    }
    return true;
  });

  if (prunedCount === 0) {
    return { prunedCount: 0, memoriesMd };
  }

  return {
    prunedCount,
    memoriesMd: kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n',
  };
}

/**
 * 执行一次完整的记忆整理、习惯与说话方式自省循环及版本快照存档（支持本地网关 LLM 总结与纯 TS 规则兜底）
 */
export async function consolidatePersonaEvolution(
  slug: string,
  options?: {
    force?: boolean;
    reason?: string;
    snapshotKind?: SnapshotKind;
    /** 后台自动触发：受「后台调用」的开关和每日上限约束，超出时只用本机规则整理 */
    auto?: boolean;
    /** 自动触发时：这次要整理的消息。整理成了才把进度推到最后一条 */
    batch?: ConversationMessage[];
  }
): Promise<EvolutionResult> {
  const persona = await storageRepo.getPersona(slug);
  if (!persona) {
    return {
      evolved: false,
      addedMemories: [],
      addedHabits: [],
      addedStyleRules: [],
      prunedSchedules: 0,
      usedLLM: false,
      summary: '未找到对应角色',
    };
  }

  const [recentMessages, settings] = await Promise.all([
    options?.batch ?? storageRepo.getConversation(slug, REVIEW_BATCH_MESSAGES),
    storageRepo.getSettings(),
  ]);

  const userStyle = analyzeUserChatStyle(recentMessages);
  const llm = resolveLlmConfig(settings);
  const canCallUpstream = llm.canCall && recentMessages.length > 0;

  let candidateMemories: string[] = [];
  let candidateHabits: EvidencedMemory[] = [];
  /** 每条新记忆的出处 */
  const sources = new Map<string, MemorySource>();
  const userMessages = recentMessages.filter((m) => m.role === 'user');
  let candidateStyleRules: string[] = [];
  let candidatePersonalityTags: string[] = [];
  let candidateTraitDeltas: Partial<Record<NumericTraitKey, number>> | undefined;
  let candidateAppearanceUpdate = '';
  let candidateUserImpression: Partial<UserImpression> | undefined;
  let llmSummary = '';
  let usedLLM = false;
  let accepted: EvidencedMemory[] = [];
  let supplied: ReturnType<typeof missedVitalFacts> = [];
  let review: ReviewOutcome = 'done';

  if (canCallUpstream) {
    review = 'unreachable';
    try {
      let line = 0;
      const transcript = recentMessages
        .map((m) => `${m.role === 'user' ? `用户[${(line += 1)}]` : persona.name}: ${m.content.slice(0, 600)}`)
        .join('\n');

      const correctionsText = (persona.corrections || [])
        .slice(-8)
        .map((c) => `- ${c.correction}`)
        .join('\n');

      const currentTagsText = (persona.profile.personalityTags || []).join('、') || '暂无';
      const currentAppearanceText = persona.profile.appearanceAnchor || '未设定';

      const styleTargetHint = persona.spec?.fingerprint
        ? '贴合 TA 本人已有的真实口吻特征'
        : '贴近当代年轻人微信聊天方式';

      const prompt = `请分析以下最近对话与用户纠偏，同时完成「长期记忆提取」「相处习惯」「对话风格自省改进（去除 AI 味与多余 emoji，${styleTargetHint}）」「温和人格演进与外貌约定提炼」。
只输出严格 JSON，不要额外解释。先写 lines，再写其余的：
{
  "lines": { "1": "健康：在吃降压药", "2": "-" },
  "memories": [{ "text": "简短长期事实或用户偏好（最多 8 条，不要一次性寒暄；lines 里标了要紧的都要写）", "quote": "能证明它的用户原话，从「用户[编号]:」开头的行里逐字摘抄，不带「用户[编号]:」" }],
  "habits": [{ "text": "用户希望的相处方式或反复出现的习惯（最多 3 条）", "quote": "能证明它的用户原话，要求同上" }],
  "styleRules": ["对比对方说话方式（平均 ${userStyle.avgCharLength} 字、emoji 频率 ${userStyle.emojiPerMsg}）与你的回复，指出哪句太书面/太像AI/emoji太多，并给出下一轮说话方式改进规则（最多 2 条）"],
  "newPersonalityTags": ["从近期互动自然显现的新性格标签（2~6字中文，最多2个，不与已有标签重复）"],
  "traitDeltas": {
    "openness": 0,
    "conscientiousness": 0,
    "extraversion": 0,
    "agreeableness": 0,
    "neuroticism": 0,
    "emotionalStability": 0,
    "recoveryRate": 0
  },
  "appearanceUpdate": "若对话中明确约定或提及角色的新外貌/发型/穿搭特征则给1句简短描述，否则空字符串",
  "userImpression": {
    "nickname": "若对话中形成或约定了对用户的专属称呼则填，否则空串",
    "summary": "25字以内你此刻对用户的主观印象更新，无变化填空串",
    "observedHabits": [{ "text": "近期观察到的用户习惯/偏好/软肋（最多2条）", "quote": "能证明它的用户原话，要求同上" }],
    "recentVibe": "15字以内近期相处感受，无变化填空串"
  },
  "summary": "20字以内的本次整理摘要"
}
注意：lines 从 1 到 ${line} 一句都不能跳过，编号就是「用户[编号]」。用户在那句里说了自己或家人的要紧事，就写「类别：事情」（30 字以内），类别只能是${VITAL_KINDS.join('、')}；普通闲聊、问句、玩笑、假设和说别人的都写「-」。过几个月就不用记得的当天琐事也写「-」：开会、加班、吃了什么、累了困了不算；辞职、换工作、确诊、手术、分手才算。上面的 1、2 只是格式示例。
注意：traitDeltas 仅对本次对话明显体现变化趋势的维度给 [-0.08, 0.08] 之间的微调值，未体现变化填 0 即可。
注意：memories、habits、userImpression 只写用户在下面「近期对话」里亲口说过或答应过的事。${persona.name} 自己的喜好和经历不算用户的，也不要写成「共同喜欢」；找不到用户原话的就不要写。过敏、忌口、健康、家人、搬家换工作这类重要的事优先写进 memories。

已有性格标签：${currentTagsText}
已有外貌与画风锚点：${currentAppearanceText}

以前聊天里记下的（仅供避免重复，不要照抄）：
${getAutoMemoryLines(persona.memoriesMd).join('\n').slice(-600) || '无'}
${buildForgottenHint(persona.spec?.forgotten)}
最近纠偏记录：
${correctionsText || '无'}

近期对话：
${transcript}`;

      const ask = () => chatCompletion(
        llm,
        [
          {
            role: 'system',
            content: '你是结构化记忆与拟人口语自省蒸馏助手，只输出合法 JSON。',
          },
          { role: 'user', content: prompt },
        ],
        { purpose: 'memory', background: options?.auto, temperature: 0.3, timeoutMs: 35000 }
      );
      const answer = options?.auto ? await runInBackground('memory', settings, ask) : await ask();
      if (answer === undefined) review = settings.backgroundLimits?.memory?.enabled === false ? 'done' : 'overLimit';
      else review = 'badOutput';
      const content = answer ?? '';
      const parsed = parseJsonFromLlmOutput<{
        lines?: unknown;
        memories?: unknown[];
        habits?: unknown[];
        styleRules?: unknown[];
        newPersonalityTags?: unknown[];
        traitDeltas?: Record<string, unknown>;
        appearanceUpdate?: unknown;
        userImpression?: Record<string, unknown>;
        summary?: unknown;
      }>(content);
      if (parsed) {
        usedLLM = true;
        review = 'done';
        const cleanList = (list: unknown, max: number) =>
          Array.isArray(list)
            ? list
                .filter((x): x is string => typeof x === 'string')
                .map((x) => x.trim())
                .filter((x) => x.length >= 4 && x.length <= 120)
                .slice(0, max)
            : [];
        const said = userMessages.map((m) => m.content);
        accepted = memoriesWithEvidence(parsed.memories, said)
          .filter(({ text }) => text.trim().length >= 4 && text.trim().length <= 120)
          .slice(0, 8);
        for (const { text, quote } of accepted) sources.set(text.trim(), sourceOfQuote(quote, userMessages));
        candidateMemories = accepted.map((m) => m.text.trim());
        const known = parseMemoryItems(persona.memoriesMd, persona.spec?.memoryStats);
        supplied = missedVitalFacts(parsed.lines, userMessages, accepted, known);
        for (const { text, source } of supplied) {
          candidateMemories.push(text);
          sources.set(text, source);
        }
        candidateHabits = memoriesWithEvidence(parsed.habits, said)
          .filter(({ text }) => text.trim().length >= 4 && text.trim().length <= 120)
          .slice(0, 4);
        candidateStyleRules = cleanList(parsed.styleRules, 3);
        if (Array.isArray(parsed.newPersonalityTags)) {
          candidatePersonalityTags = parsed.newPersonalityTags
            .filter((x): x is string => typeof x === 'string')
            .map((x) => x.replace(/^#+/, '').trim())
            .filter((x) => x.length >= 2 && x.length <= 8)
            .slice(0, 4);
        }
        if (parsed.traitDeltas && typeof parsed.traitDeltas === 'object') {
          const td: Partial<Record<NumericTraitKey, number>> = {};
          for (const key of [
            'openness',
            'conscientiousness',
            'extraversion',
            'agreeableness',
            'neuroticism',
            'emotionalStability',
            'recoveryRate',
          ] as NumericTraitKey[]) {
            const val = parsed.traitDeltas[key];
            if (typeof val === 'number' && Number.isFinite(val) && Math.abs(val) >= 0.01) {
              td[key] = val;
            }
          }
          candidateTraitDeltas = td;
        }
        if (typeof parsed.appearanceUpdate === 'string') {
          candidateAppearanceUpdate = parsed.appearanceUpdate.trim();
        }
        if (parsed.userImpression && typeof parsed.userImpression === 'object') {
          const { nickname, summary, recentVibe, observedHabits } = parsed.userImpression;
          const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
          candidateUserImpression = {
            // 称呼要在聊天里真的出现过；印象和感受是 TA 的主观看法，不要求原话
            nickname: recentMessages.some((m) => text(nickname) && m.content.includes(text(nickname))) ? text(nickname) : undefined,
            summary: text(summary),
            recentVibe: text(recentVibe),
            observedHabits: memoriesWithEvidence(observedHabits, said).map((h) => h.text).slice(0, 2),
          };
        }
        if (typeof parsed.summary === 'string') {
          llmSummary = parsed.summary.trim();
        }
      }
    } catch {
      // Fallback gracefully to pure-TS heuristic extraction
    }
  }

  // Always run pure-TS heuristic fallback/supplement so offline & Vitest remain deterministic
  for (const msg of userMessages) {
    for (const fact of extractMemorableFacts(msg.content)) {
      if (candidateMemories.includes(fact) || isCovered(fact, accepted) || isSupplied(fact, msg.id, supplied)) continue;
      candidateMemories.push(fact);
      sources.set(fact, sourceOfFact(fact, msg));
    }
  }
  if (!candidateAppearanceUpdate) {
    candidateAppearanceUpdate = extractAppearanceHintFromConversation(recentMessages) || '';
  }
  const heuristicImpression = extractHeuristicUserImpression(recentMessages);
  if (heuristicImpression) {
    candidateUserImpression = {
      ...heuristicImpression,
      ...candidateUserImpression,
      observedHabits: [
        ...(heuristicImpression.observedHabits || []),
        ...(Array.isArray(candidateUserImpression?.observedHabits)
          ? candidateUserImpression.observedHabits
          : []),
      ],
    };
  }
  // 纠偏已作为 locked 条目渲染在 Correction 节，不再复制成「互动风格调整」习惯重复占用 Prompt

  if (userStyle.sampleCount > 0) {
    if (userStyle.maxBotEmojiPerTurn === 0) {
      candidateStyleRules.push('对方基本不发表情符号，保持纯文字口语回复（0 个 emoji）');
    } else {
      candidateStyleRules.push('单轮最多保留 1 个克制表情，避免油腻连发');
    }
    if (userStyle.lengthBucket === 'short') {
      candidateStyleRules.push(
        `对齐对方精简打字节奏（约 ${userStyle.avgCharLength} 字），用短句分条聊`
      );
    }
    if (!userStyle.usesTrailingPeriod) {
      candidateStyleRules.push('短气泡末尾不打“。”，保持微信日常松弛停顿');
    }
  }

  const reason = options?.reason || '记忆与说话方式自省整理';
  const snapshotKind: SnapshotKind = options?.snapshotKind || 'manual';
  const batch = options?.batch;

  // LLM 调用期间角色可能已被其他写入修改：在锁内基于最新记录重新合并，避免覆盖并发写入
  let outcome: Omit<EvolutionResult, 'usedLLM' | 'persona' | 'rejectedRules'> | null = null;
  let rejectedRules: Array<{ text: string; reason: string }> = [];
  const saved = await storageRepo.updatePersona(slug, async (fresh) => {
    const freshSpec = ensurePersonaSpec(fresh.personaMd, fresh.spec);
    const pruned = archiveExpiredSchedules(fresh.memoriesMd, new Date(), freshSpec.memoryStats);
    let nextMemoriesMd = pruned.memoriesMd;
    let memoryStats = pruned.stats;
    const { forgotten } = freshSpec;
    const addedMemories: string[] = [];
    for (const mem of candidateMemories) {
      const merged = addMemoryWithRetention(nextMemoriesMd, mem, memoryStats, { forgotten, source: sources.get(mem) });
      if (merged.updated) {
        nextMemoriesMd = merged.memoriesMd;
        memoryStats = merged.stats;
        addedMemories.push(mem);
      }
    }

    // 新学到的习惯 / 风格规则先经过护栏与冲突消解，再以「试用」状态进入 Prompt
    const source = usedLLM ? 'llm' : 'heuristic';
    const admitted = admitCandidates({ ...freshSpec, memoryStats }, [
      ...candidateHabits.filter(({ text }) => !isForgotten(text, forgotten)).map(({ text, quote }) => {
        const { messageId } = sourceOfQuote(quote, userMessages);
        return { kind: 'habit' as const, text, source: source as 'llm' | 'heuristic', evidenceMsgIds: messageId ? [messageId] : [] };
      }),
      ...candidateStyleRules.map((text) => ({ kind: 'style' as const, text, source: source as 'llm' | 'heuristic' })),
    ]);
    const learnedMerge = { spec: admitted.spec };
    const addedHabits = admitted.trialed.filter((it) => it.kind === 'habit').map((it) => it.text);
    const addedStyleRules = admitted.trialed.filter((it) => it.kind === 'style').map((it) => it.text);
    rejectedRules = admitted.rejected;

    // 1) 增量合并人格指纹标签（只增不删原核心标签，去重且最多保留 10 个）
    const existingTags = Array.isArray(fresh.profile.personalityTags)
      ? fresh.profile.personalityTags
      : [];
    const addedPersonalityTags: string[] = [];
    const nextTags = [...existingTags];
    for (const tag of candidatePersonalityTags) {
      if (addedPersonalityTags.length >= 2 || nextTags.length >= 10) break;
      const norm = tag.toLowerCase();
      if (!nextTags.some((t) => t.trim().toLowerCase() === norm)) {
        nextTags.push(tag);
        addedPersonalityTags.push(tag);
      }
    }

    // 2) 平滑微调大五性格特质（单次 ±0.08 且受初始锚点 ±0.20 护栏约束，防止长期聊天洗白原性格）
    const baseTraits =
      learnedMerge.spec.traits || heuristicTraits(fresh.personaMd, fresh.profile);
    const baselineTraits = learnedMerge.spec.baselineTraits ?? { ...baseTraits };
    const traitUpdate = applySmoothTraitDeltas(baseTraits, candidateTraitDeltas, baselineTraits);
    if (traitUpdate.updated || !learnedMerge.spec.baselineTraits) {
      learnedMerge.spec = {
        ...learnedMerge.spec,
        baselineTraits,
        traits: traitUpdate.updated ? traitUpdate.traits : baseTraits,
      };
    }

    // 3) 对话外貌锚点渐进补充（受 appearanceAnchorLocked 保护）
    const appearanceMerge = mergeAppearanceAnchorUpdate(
      fresh.profile.appearanceAnchor,
      candidateAppearanceUpdate,
      fresh.profile.appearanceAnchorLocked
    );

    // 4) 沉淀按角色隔离的「TA 眼中的你」认知档案
    const impressionMerge = mergeUserImpression(
      learnedMerge.spec.userImpression,
      candidateUserImpression && {
        ...candidateUserImpression,
        summary: isForgotten(String(candidateUserImpression.summary ?? ''), forgotten) ? undefined : candidateUserImpression.summary,
        observedHabits: (Array.isArray(candidateUserImpression.observedHabits)
          ? candidateUserImpression.observedHabits
          : []
        ).filter((h) => !isForgotten(String(h), forgotten)),
      }
    );
    if (impressionMerge.updated) {
      learnedMerge.spec = {
        ...learnedMerge.spec,
        userImpression: impressionMerge.impression,
      };
    }

    const hasChanges =
      addedMemories.length > 0 ||
      addedHabits.length > 0 ||
      addedStyleRules.length > 0 ||
      addedPersonalityTags.length > 0 ||
      traitUpdate.updated ||
      appearanceMerge.updated ||
      impressionMerge.updated ||
      pruned.archivedCount > 0;

    const evolutionState =
      batch ? nextEvolutionState(fresh.evolution, batch, review) : fresh.evolution;

    if (!hasChanges) {
      outcome = null;
      // 仍需持久化游标，避免重启后重复整理同一轮
      return batch ? { ...fresh, evolution: evolutionState } : null;
    }

    const growthNotes: string[] = [];
    if (addedPersonalityTags.length > 0) {
      growthNotes.push(`新增性格标签「${addedPersonalityTags.join('、')}」`);
    }
    if (traitUpdate.updated) {
      growthNotes.push(`微调性格特质(${traitUpdate.changedKeys.length}项)`);
    }
    if (appearanceMerge.updated) {
      growthNotes.push('更新外貌锚点');
    }
    if (impressionMerge.updated) {
      growthNotes.push('更新了对你的印象');
    }

    const baseSummary =
      llmSummary ||
      `新增 ${addedMemories.length} 条记忆，${addedHabits.length} 条习惯与 ${addedStyleRules.length} 条口吻规则进入试用${
        pruned.archivedCount > 0 ? `，归档 ${pruned.archivedCount} 条过期日程` : ''
      }`;
    const summaryText =
      growthNotes.length > 0 ? `${baseSummary}；${growthNotes.join('、')}` : baseSummary;

    const snap = await storageRepo.writeSnapshotFrom(fresh, reason, summaryText, snapshotKind);
    outcome = {
      evolved: true,
      snapshotId: snap.id,
      addedMemories,
      addedHabits,
      addedStyleRules,
      addedPersonalityTags,
      updatedTraits: traitUpdate.changedKeys,
      updatedAppearanceAnchor: appearanceMerge.updated ? appearanceMerge.anchor : undefined,
      prunedSchedules: pruned.archivedCount,
      summary: summaryText,
    };
    return {
      ...fresh,
      profile: {
        ...fresh.profile,
        ...(addedPersonalityTags.length > 0 ? { personalityTags: nextTags } : {}),
        ...(appearanceMerge.updated ? { appearanceAnchor: appearanceMerge.anchor } : {}),
      },
      spec: learnedMerge.spec,
      memoriesMd: nextMemoriesMd,
      evolution: evolutionState,
      updatedAt: new Date().toISOString(),
    };
  });

  if (outcome) {
    return {
      ...(outcome as Omit<EvolutionResult, 'usedLLM' | 'persona' | 'rejectedRules'>),
      usedLLM,
      rejectedRules,
      persona: saved || persona,
    };
  }

  return {
    evolved: false,
    addedMemories: [],
    addedHabits: [],
    addedStyleRules: [],
    prunedSchedules: 0,
    usedLLM,
    rejectedRules,
    summary: options?.force
      ? '已强制整理：记忆与对话风格已处于最新状态'
      : '记忆与对话风格已处于最新状态，暂无新增改动',
    persona: saved || persona,
  };
}

/** done：看过了（或没有模型可用，规则看过了）；其余三种都没看成，要补 */
type ReviewOutcome = 'done' | 'unreachable' | 'badOutput' | 'overLimit';

/** 一次最多看多少条消息；积压更多就分几轮看完 */
export const REVIEW_BATCH_MESSAGES = 40;
const RETRY_BASE_MS = 10 * 60_000;
const RETRY_MAX_MS = 6 * 3600_000;
/** 模型每次都答非所问的一批，试这么多次就跳过，免得后面的永远轮不到 */
const BAD_OUTPUT_TRIES = 3;

function reviewedUntil(state: PersonaEvolutionState | undefined): number {
  const ms = Date.parse(state?.reviewedUntil ?? state?.lastEvolvedAt ?? '');
  return Number.isFinite(ms) ? ms : -Infinity;
}

/** 还没整理过的下一批消息：从最早的开始，不跳过。newUserTurns 是全部积压里你说了几句 */
export function nextReviewBatch(
  messages: ConversationMessage[],
  state: PersonaEvolutionState | undefined
): { batch: ConversationMessage[]; newUserTurns: number } {
  const since = reviewedUntil(state);
  const pending = messages.filter((m) => Date.parse(m.timestamp) > since);
  let end = Math.min(pending.length, REVIEW_BATCH_MESSAGES);
  // 同一时刻的消息不能拆开：进度按时间记，拆开会漏掉后半
  while (end > 0 && end < pending.length && pending[end].timestamp === pending[end - 1].timestamp) end += 1;
  return { batch: pending.slice(0, end), newUserTurns: pending.filter((m) => m.role === 'user').length };
}

/** 看成了才往前走；没看成就留在原地，隔一阵再试 */
export function nextEvolutionState(
  state: PersonaEvolutionState | undefined,
  batch: ConversationMessage[],
  review: ReviewOutcome,
  now = Date.now()
): PersonaEvolutionState {
  const prev = state ?? { lastEvolvedUserTurn: 0 };
  const failures = (prev.failures ?? 0) + 1;
  if (review === 'done' || (review === 'badOutput' && failures >= BAD_OUTPUT_TRIES)) {
    return {
      lastEvolvedUserTurn: prev.lastEvolvedUserTurn + batch.filter((m) => m.role === 'user').length,
      lastEvolvedAt: new Date(now).toISOString(),
      reviewedUntil: new Date(Math.max(...batch.map((m) => Date.parse(m.timestamp)))).toISOString(),
      pendingSignals: 0,
    };
  }
  // 今天的次数用完不算失败，过一小时再看看
  const wait = review === 'overLimit' ? 3600_000 : Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1));
  return {
    ...prev,
    failures: review === 'overLimit' ? prev.failures : failures,
    retryAt: new Date(now + wait).toISOString(),
  };
}

/**
 * 每累计几轮用户对话，在后台整理一次记忆与说话方式（同一角色不会同时跑两次）
 */
const inFlightEvolution = new Set<string>();

export const QUIET_EVOLUTION_TURNS = 8;
export const SIGNAL_EVOLUTION_TURNS = 3;

/**
 * 信号驱动触发：上次整理后有显式/负面反馈时 3 轮就整理；一切平稳时 8 轮整理一次
 */
export function isEvolutionDue(
  newUserTurns: number,
  pendingSignals: number,
  opts: { quietTurns?: number; signalTurns?: number } = {}
): boolean {
  const quiet = opts.quietTurns ?? QUIET_EVOLUTION_TURNS;
  const signal = opts.signalTurns ?? SIGNAL_EVOLUTION_TURNS;
  return newUserTurns >= quiet || (pendingSignals > 0 && newUserTurns >= signal);
}

export async function maybeRunAutoEvolution(slug: string): Promise<boolean> {
  if (process.env.VITEST) return false;
  return runAutoEvolutionIfDue(slug);
}

/**
 * 判断是否到了自动整理的时机（游标持久化在角色元数据中），到期则执行；可在测试中直接调用
 */
export async function runAutoEvolutionIfDue(
  slug: string,
  opts: { quietTurns?: number; signalTurns?: number; conversationSlug?: string } = {}
): Promise<boolean> {
  if (inFlightEvolution.has(slug)) return false;
  const [allMsgs, persona] = await Promise.all([
    storageRepo.getConversation(opts.conversationSlug || slug, 0),
    storageRepo.getPersona(slug),
  ]);
  if (!persona) return false;
  if (Date.parse(persona.evolution?.retryAt ?? '') > Date.now()) return false;
  // 会话文件只保留最近 200 条消息，所以按「还没整理过的消息」判断，而不是总条数取模
  const { batch, newUserTurns } = nextReviewBatch(allMsgs, persona.evolution);
  if (!isEvolutionDue(newUserTurns, persona.evolution?.pendingSignals ?? 0, opts)) {
    return false;
  }
  const userTurnCount =
    (persona.evolution?.lastEvolvedUserTurn ?? 0) + batch.filter((m) => m.role === 'user').length;

  inFlightEvolution.add(slug);
  try {
    const res = await consolidatePersonaEvolution(slug, {
      reason: `第 ${userTurnCount} 轮自动记忆与风格自省`,
      snapshotKind: 'auto',
      auto: true,
      batch,
    });
    return res.evolved;
  } finally {
    inFlightEvolution.delete(slug);
  }
}

export interface PostTurnLearningResult {
  quality?: number;
  transitions: TrialTransition[];
  signalCounted: boolean;
}

/**
 * 每轮回复落库后执行：用「上一轮回复的风格分 + 用户这句话的反应」推进试用规则状态机，
 * 记录本轮被想起的记忆，并累计反馈信号供信号驱动触发使用
 */
export async function runPostTurnLearning(
  slug: string,
  options: { conversationSlug?: string; recalledMemories?: string[] } = {}
): Promise<PostTurnLearningResult> {
  const messages = await storageRepo.getConversation(options.conversationSlug || slug, 40);
  const turn = evaluateLastTurn(messages);
  const recalled = options.recalledMemories || [];
  const result: PostTurnLearningResult = { transitions: [], signalCounted: false };
  if (!turn && recalled.length === 0) return result;

  await storageRepo.updatePersona(slug, (persona) => {
    let spec = ensurePersonaSpec(persona.personaMd, persona.spec);
    let evolution = persona.evolution;
    if (turn) {
      const applied = applyTurnQuality(spec, turn);
      spec = applied.spec;
      result.quality = turn.quality;
      result.transitions = applied.transitions;
      if (turn.signal.explicit || turn.signal.polarity === 'negative') {
        result.signalCounted = true;
        evolution = {
          ...(evolution ?? { lastEvolvedUserTurn: 0 }),
          pendingSignals: (evolution?.pendingSignals ?? 0) + 1,
        };
      }
    }
    if (recalled.length) {
      spec = { ...spec, memoryStats: recordRecall(spec.memoryStats, recalled) };
    }
    return { ...persona, spec, evolution };
  });
  return result;
}

/**
 * 每轮对话结束后的后台学习流水线：沉淀记忆 → 推进试用 → 必要时触发整理
 */
export async function runPostTurnPipeline(params: {
  slug: string;
  conversationSlug: string;
  userText: string;
  reply: string;
  recalledMemories: string[];
}): Promise<void> {
  await autoPersistTurnMemory(params.slug, params.userText, params.reply, params.conversationSlug);
  await runPostTurnLearning(params.slug, {
    conversationSlug: params.conversationSlug,
    recalledMemories: params.recalledMemories,
  });
  // @ 唤起的角色只记忆，不在别的角色的会话里做整理
  if (params.slug === params.conversationSlug) {
    await maybeRunAutoEvolution(params.slug);
    if (!process.env.VITEST) {
      void maybeAutoPublishMoment(params.slug, 'chat').catch(() => {});
    }
  }
}
