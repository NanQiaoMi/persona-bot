import { summarizeParticipants, type ParsedChatMessage } from '@/lib/parsers';
import { resolveParticipant } from '@/lib/persona/corpus/build';
import { buildPairs } from '@/lib/persona/corpus/pairs';
import type { FewShotScene } from '@/lib/persona/spec';
import { measureReply, type ReplyMetrics } from './metrics';

export interface HoldoutQuestion {
  t: string;
  user: string;
  referenceReply: string[];
  scene: FewShotScene;
}

export interface HoldoutSplitResult {
  trainText: string;
  trainCount: number;
  holdoutCount: number;
  resolvedTarget: string;
  resolvedSelf: string | null;
  questions: HoldoutQuestion[];
}

export interface FidelityEvalPair {
  generated: string | string[];
  reference: string[];
}

export interface FidelityReport {
  mode: 'offline' | 'live';
  sourceLabel: string;
  questionCount: number;
  total: number;
  subscores: {
    length: number;
    burst: number;
    punctuationEmoji: number;
    catchphrase: number;
    deAI: number;
  };
  stats: {
    avgGenLen: number;
    avgRefLen: number;
    avgGenBubbles: number;
    avgRefBubbles: number;
    genEmojiPerBubble: number;
    refEmojiPerBubble: number;
    genPeriodRate: number;
    refPeriodRate: number;
    genExclPerBubble: number;
    refExclPerBubble: number;
    genCatchphraseRate: number;
    refCatchphraseRate: number;
    aiClicheHits: number;
    oocHits: number;
    hostQuestions: number;
    markdownHits: number;
  };
}

const clamp = (value: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, value));
const round2 = (value: number) => Number(value.toFixed(2));

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatBlockTime(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours()
  )}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function serializeMessagesForDistill(messages: ParsedChatMessage[]): string {
  const hasAnyTime = messages.some((message) => message.hasTimestamp);
  if (!hasAnyTime) {
    return messages
      .map((message) => `${message.sender}: ${message.content.replace(/\r?\n+/g, ' ').trim()}`)
      .join('\n');
  }
  return messages
    .map((message) => `${formatBlockTime(message.timestamp)} ${message.sender}\n${message.content}`)
    .join('\n');
}

function evenlySample<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  if (limit <= 0) return [];
  if (limit === 1) return [items[0]];
  const out: T[] = [];
  for (let i = 0; i < limit; i += 1) {
    const idx = Math.min(items.length - 1, Math.round((i * (items.length - 1)) / (limit - 1)));
    out.push(items[idx]);
  }
  return out;
}

/**
 * 按时间把聊天记录切成「前 90% 训练集 + 后 10% 真实考题」。
 * 考题只从切分后的后段抽取，不泄露到蒸馏输入文本中。
 */
export function splitChatLogForHoldout(
  messages: ParsedChatMessage[],
  options: {
    targetName: string;
    selfName?: string | null;
    holdoutRatio?: number;
    maxQuestions?: number;
  }
): HoldoutSplitResult {
  const nonSystem = messages.filter((message) => !message.isSystem);
  const participants = summarizeParticipants(nonSystem);
  const resolvedTarget =
    resolveParticipant(participants, options.targetName) ||
    participants[0]?.name ||
    options.targetName;
  const resolvedSelf = options.selfName
    ? resolveParticipant(participants, options.selfName) || options.selfName
    : participants.find((p) => p.name !== resolvedTarget)?.name ?? null;

  if (nonSystem.length < 4) {
    return {
      trainText: serializeMessagesForDistill(nonSystem),
      trainCount: nonSystem.length,
      holdoutCount: 0,
      resolvedTarget,
      resolvedSelf,
      questions: [],
    };
  }

  const ratio = Math.max(0.05, Math.min(0.4, options.holdoutRatio ?? 0.1));
  const splitAt = Math.max(1, Math.min(nonSystem.length - 1, Math.floor(nonSystem.length * (1 - ratio))));
  const trainMessages = nonSystem.slice(0, splitAt);
  const holdoutMessages = nonSystem.slice(splitAt);

  const isTarget = (sender: string) => sender === resolvedTarget;
  const isSelf = (sender: string) => (resolvedSelf ? sender === resolvedSelf : sender !== resolvedTarget);

  const maxQuestions = options.maxQuestions ?? 20;
  const rawPairs = buildPairs(holdoutMessages, isTarget, isSelf, Math.max(maxQuestions * 3, 60));
  const sampled = evenlySample(rawPairs, maxQuestions);

  return {
    trainText: serializeMessagesForDistill(trainMessages),
    trainCount: trainMessages.length,
    holdoutCount: holdoutMessages.length,
    resolvedTarget,
    resolvedSelf,
    questions: sampled.map((pair) => ({
      t: pair.t,
      user: pair.user,
      referenceReply: pair.reply,
      scene: pair.scene,
    })),
  };
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function lengthScore(avgGen: number, avgRef: number): number {
  if (avgGen <= 0 && avgRef <= 0) return 100;
  if (avgGen <= 0 || avgRef <= 0) return 0;
  const ratio = avgGen / avgRef;
  if (ratio >= 0.7 && ratio <= 1.4) return 100;
  const dist = Math.abs(Math.log(ratio)) - Math.log(1.4);
  return clamp(Math.round((1 - dist * 0.9) * 100));
}

function burstScore(avgGenBubbles: number, avgRefBubbles: number): number {
  const diff = Math.abs(avgGenBubbles - avgRefBubbles);
  if (diff <= 0.4) return 100;
  return clamp(Math.round((1 - (diff - 0.4) / 2.0) * 100));
}

function rateCloseness(actual: number, target: number, tolerance: number): number {
  const diff = Math.abs(actual - target);
  if (diff <= tolerance) return 1;
  return Math.max(0, Math.min(1, 1 - (diff - tolerance) / (tolerance * 3 + 0.35)));
}

/** 说得太少按比例扣；比本人明显更频繁（超出 0.25）是硬塞，同样扣分 */
function catchphraseScore(phraseCount: number, genRate: number, refRate: number): number {
  if (phraseCount === 0) return 100;
  const under = refRate > 0 ? Math.min(1, genRate / refRate) : 1;
  const stuffing = Math.max(0, genRate - refRate - 0.25);
  return clamp(Math.round((under - stuffing) * 100));
}

function replyDeAiScore(metrics: ReplyMetrics): number {
  const penalty =
    metrics.aiClicheHits.length * 15 +
    metrics.oocHits.length * 40 +
    (metrics.hostQuestion ? 10 : 0) +
    Math.min(20, metrics.stageDirectionCount * 8) +
    Math.min(20, metrics.markdownCount * 6);
  return clamp(100 - penalty);
}

/**
 * 纯规则还原度评测：将生成回复与真实聊天记录里的考题回复做风格对比。
 */
export function scoreFidelityAgainstReference(
  pairs: FidelityEvalPair[],
  options: {
    catchphrases?: string[];
    mode?: 'offline' | 'live';
    sourceLabel?: string;
  } = {}
): FidelityReport {
  const catchphrases = (options.catchphrases || []).map((c) => c.trim()).filter(Boolean);
  const mode = options.mode ?? 'offline';
  const sourceLabel = options.sourceLabel ?? 'synthetic-fixture';

  if (pairs.length === 0) {
    return {
      mode,
      sourceLabel,
      questionCount: 0,
      total: 0,
      subscores: { length: 0, burst: 0, punctuationEmoji: 0, catchphrase: 0, deAI: 0 },
      stats: {
        avgGenLen: 0,
        avgRefLen: 0,
        avgGenBubbles: 0,
        avgRefBubbles: 0,
        genEmojiPerBubble: 0,
        refEmojiPerBubble: 0,
        genPeriodRate: 0,
        refPeriodRate: 0,
        genExclPerBubble: 0,
        refExclPerBubble: 0,
        genCatchphraseRate: 0,
        refCatchphraseRate: 0,
        aiClicheHits: 0,
        oocHits: 0,
        hostQuestions: 0,
        markdownHits: 0,
      },
    };
  }

  const genMetrics = pairs.map((pair) => measureReply(pair.generated, { catchphrases }));
  const refMetrics = pairs.map((pair) => measureReply(pair.reference, { catchphrases }));

  const avgGenLen = round2(mean(genMetrics.map((m) => m.avgBubbleLen)));
  const avgRefLen = round2(mean(refMetrics.map((m) => m.avgBubbleLen)));
  const avgGenBubbles = round2(mean(genMetrics.map((m) => m.bubbleCount)));
  const avgRefBubbles = round2(mean(refMetrics.map((m) => m.bubbleCount)));

  const genEmojiPerBubble = round2(mean(genMetrics.map((m) => m.emojiPerBubble)));
  const refEmojiPerBubble = round2(mean(refMetrics.map((m) => m.emojiPerBubble)));
  const genPeriodRate = round2(mean(genMetrics.map((m) => m.trailingPeriodRate)));
  const refPeriodRate = round2(mean(refMetrics.map((m) => m.trailingPeriodRate)));
  const genExclPerBubble = round2(mean(genMetrics.map((m) => m.exclamationPerBubble)));
  const refExclPerBubble = round2(mean(refMetrics.map((m) => m.exclamationPerBubble)));

  const genCatchphraseRate = round2(
    genMetrics.filter((m) => m.catchphraseHits.length > 0).length / pairs.length
  );
  const refCatchphraseRate = round2(
    refMetrics.filter((m) => m.catchphraseHits.length > 0).length / pairs.length
  );

  const aiClicheHits = genMetrics.reduce((sum, m) => sum + m.aiClicheHits.length, 0);
  const oocHits = genMetrics.reduce((sum, m) => sum + m.oocHits.length, 0);
  const hostQuestions = genMetrics.filter((m) => m.hostQuestion).length;
  const markdownHits = genMetrics.reduce((sum, m) => sum + m.markdownCount, 0);

  const lenSub = lengthScore(avgGenLen, avgRefLen);
  const burstSub = burstScore(avgGenBubbles, avgRefBubbles);
  const punctSub = clamp(
    Math.round(
      mean([
        rateCloseness(genEmojiPerBubble, refEmojiPerBubble, 0.2),
        rateCloseness(genPeriodRate, refPeriodRate, 0.25),
        rateCloseness(genExclPerBubble, refExclPerBubble, 0.3),
      ]) * 100
    )
  );
  const catchSub = catchphraseScore(catchphrases.length, genCatchphraseRate, refCatchphraseRate);
  const deAISub = clamp(Math.round(mean(genMetrics.map(replyDeAiScore))));

  const total = clamp(
    Math.round(lenSub * 0.2 + burstSub * 0.15 + punctSub * 0.2 + catchSub * 0.15 + deAISub * 0.3)
  );

  return {
    mode,
    sourceLabel,
    questionCount: pairs.length,
    total,
    subscores: {
      length: lenSub,
      burst: burstSub,
      punctuationEmoji: punctSub,
      catchphrase: catchSub,
      deAI: deAISub,
    },
    stats: {
      avgGenLen,
      avgRefLen,
      avgGenBubbles,
      avgRefBubbles,
      genEmojiPerBubble,
      refEmojiPerBubble,
      genPeriodRate,
      refPeriodRate,
      genExclPerBubble,
      refExclPerBubble,
      genCatchphraseRate,
      refCatchphraseRate,
      aiClicheHits,
      oocHits,
      hostQuestions,
      markdownHits,
    },
  };
}

/** 生成只包含分数与聚合统计的基线报告（绝不写入任何原话或路径） */
export function formatFidelityBaselineMarkdown(
  report: FidelityReport,
  dateStr = new Date().toISOString().slice(0, 10)
): string {
  const s = report.subscores;
  const st = report.stats;
  return [
    '# 蒸馏还原度评测基线 (Distill Fidelity Baseline)',
    '',
    '评测完全基于纯 TS 规则打分（前 90% 聊天记录蒸馏，后 10% 真实对话对作考题），不调用裁判模型：',
    '',
    '```bash',
    'npm run eval:distill -- --offline',
    '```',
    '',
    `## ${dateStr} 基线（\`${report.sourceLabel}\` · \`${report.mode}\` · ${report.questionCount} 道考题）`,
    '',
    '| 指标 | 分数 / 数值 |',
    '|------|-------------|',
    `| **综合还原度 (total)** | **${report.total}** |`,
    `| 句长接近度 (length) | ${s.length} |`,
    `| 连发习惯接近度 (burst) | ${s.burst} |`,
    `| 标点与 Emoji 习惯 (punctuationEmoji) | ${s.punctuationEmoji} |`,
    `| 口头禅命中率 (catchphrase) | ${s.catchphrase} |`,
    `| 去 AI 味 (deAI) | ${s.deAI} |`,
    '',
    '### 聚合统计对比（生成 vs 真实）',
    '',
    '| 维度 | 生成回复 | 真实回复 |',
    '|------|----------|----------|',
    `| 平均气泡字数 | ${st.avgGenLen} | ${st.avgRefLen} |`,
    `| 平均每轮条数 | ${st.avgGenBubbles} | ${st.avgRefBubbles} |`,
    `| 每条 Emoji 数 | ${st.genEmojiPerBubble} | ${st.refEmojiPerBubble} |`,
    `| 句尾句号比例 | ${st.genPeriodRate} | ${st.refPeriodRate} |`,
    `| 每条感叹号数 | ${st.genExclPerBubble} | ${st.refExclPerBubble} |`,
    `| 口头禅命中率 | ${st.genCatchphraseRate} | ${st.refCatchphraseRate} |`,
    '',
    `- 客服套话命中：${st.aiClicheHits} · 出戏词命中：${st.oocHits} · 主持人反问：${st.hostQuestions} · Markdown 命中：${st.markdownHits}`,
    '',
  ].join('\n');
}
