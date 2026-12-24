import {
  type ChatFormat,
  parseChatLog,
  type ParseChatLogResult,
  type ParsedChatMessage,
} from '@/lib/parsers';
import { chatCompletion, resolveLlmConfig } from '@/lib/llm/client';
import { filterParsedLogByDateRange } from '@/lib/persona/distiller';
import { buildFingerprintFromLines, type StyleFingerprint } from '@/lib/persona/fingerprint';
import { textSimilarity } from '@/lib/persona/learned';
import { isForgotten } from '@/lib/persona/memory-items';
import { memoryKey } from '@/lib/persona/memory-lifecycle';
import { inferPersonaMind } from '@/lib/persona/mind';
import { MEMORY_CHUNK_EXTRACT_PROMPT } from '@/lib/persona/prompts';
import {
  ensurePersonaSpec,
  type ForgottenMemory,
  type MemoryStat,
  type PersonaMindSpec,
  type PersonaTraitsSpec,
} from '@/lib/persona/spec';
import { applySmoothTraitDeltas, type NumericTraitKey } from '@/lib/persona/traits';
import { storageRepo } from '@/lib/storage/repository';
import type { PersonaRecord, PersonaSnapshot } from '@/lib/storage/types';
import { extractNicknamesForSelf, resolveParticipant } from './build';
import { extractCatchphrases, extractTopicWords } from './catchphrase';
import { buildMemoryChunks } from './chunks';
import {
  dedupeMemories,
  type ExtractedMemory,
  GROUNDED_MEMORY_HEADING,
  mapMemoryChunks,
  renderMemoryLine,
} from './memories';
import { findBusiestDays } from './offline';
import { buildPairs, selectFewShotsFromPairs } from './pairs';
import { evenlySample, sampleRepresentativeLines } from './sample';
import { loadCorpus, saveCorpus } from './store';
import {
  CORPUS_PAIRS_CAP,
  CORPUS_TARGET_LINES_CAP,
  type CorpusLine,
  type CorpusPair,
  type PersonaCorpus,
} from './types';

export type AppendStageId = 'snapshot' | 'parse' | 'memories' | 'style' | 'save';

export interface AppendStage {
  id: AppendStageId;
  label: string;
  status: 'running' | 'done' | 'skipped' | 'failed';
  ms: number;
  detail?: string;
}

export interface AppendChatLogInput {
  chatLogText: string;
  targetSpeaker?: string;
  selfName?: string;
  chatLogFilenames?: string[];
  forceFormat?: ChatFormat;
  dateRange?: { start?: string; end?: string };
  /** 可选外部性格微调建议（仍严格受 baselineTraits ± 0.20 护栏约束） */
  traitDeltas?: Partial<Record<NumericTraitKey, number>>;
}

export interface AppendOptions {
  onStage?: (stage: AppendStage) => void;
  onWarning?: (message: string) => void;
  signal?: AbortSignal;
}

export interface CorpusSummaryPayload {
  targetName: string;
  selfName: string | null;
  total: number;
  targetText: number;
  selfText: number;
  dateRange: { start: string | null; end: string | null };
  importedAt: string;
  filenamesCount: number;
  catchphrases: Array<{ phrase: string; count: number }>;
}

export interface AppendResult {
  persona: PersonaRecord;
  snapshot: PersonaSnapshot | null;
  isLiveLLM: boolean;
  addedTargetCount: number;
  duplicateCount: number;
  corpusSummary: CorpusSummaryPayload;
  stageLog: AppendStage[];
  warnings: string[];
}

export interface MergeCorpusResult {
  mergedCorpus: PersonaCorpus;
  addedTargetCount: number;
  duplicateCount: number;
  newMessagesForMemory: ParsedChatMessage[];
  resolvedTarget: string | null;
  resolvedSelf: string | null;
  warnings: string[];
}

const OBSERVATION_HEADING = '## 从新聊天记录补充的观察';
const OFFLINE_APPEND_HEADING = '## 补充聊天记录的客观摘要';
const MEMORY_MAP_TIMEOUT_MS = 45000;
const MEMORY_MAP_CONCURRENCY = 3;
const MAX_FEW_SHOTS = 8;
const NEIGHBOR_WINDOW_MS = 30 * 60 * 1000;

function abortError(): Error {
  const err = new Error('追加已取消');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
}

function isTextMessage(message: ParsedChatMessage): boolean {
  return !message.isSystem && message.type === 'text' && message.content.trim().length > 0;
}

function targetLineKey(t: string, text: string): string {
  return `${t}|${text.trim()}`;
}

function pairKey(pair: CorpusPair): string {
  return `${pair.t}|${pair.user.trim()}|${pair.reply.join('\n').trim()}`;
}

function minIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return new Date(a).getTime() <= new Date(b).getTime() ? a : b;
}

function maxIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b;
}

function formatDay(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function computeAvgBubblesFromMessages(
  messages: ParsedChatMessage[],
  isTarget: (sender: string) => boolean
): { turns: number; targetCount: number } {
  let turns = 0;
  let targetCount = 0;
  let previousSide: 'target' | 'other' | null = null;
  let previous: ParsedChatMessage | null = null;
  for (const message of messages) {
    if (!isTextMessage(message)) continue;
    const side = isTarget(message.sender) ? 'target' : 'other';
    if (side === 'target') {
      targetCount += 1;
      const sameTurn =
        previousSide === 'target' &&
        previous !== null &&
        (!message.hasTimestamp ||
          !previous.hasTimestamp ||
          message.timestamp.getTime() - previous.timestamp.getTime() < NEIGHBOR_WINDOW_MS);
      if (!sameTurn) turns += 1;
    }
    previousSide = side;
    previous = message;
  }
  return { turns, targetCount };
}

/**
 * 将新解析的聊天记录与现有语料包去重合并，并分离出仅用于增量记忆抽取的新增消息。
 */
export function mergeCorpusData(
  existing: PersonaCorpus | null,
  incomingParsed: ParseChatLogResult,
  options: {
    targetName: string;
    selfName?: string | null;
    filenames?: string[];
    importedAt?: string;
  }
): MergeCorpusResult {
  const warnings: string[] = [];
  const messages = incomingParsed.messages.filter((message) => !message.isSystem);
  const resolvedTarget =
    resolveParticipant(incomingParsed.participants, options.targetName) ||
    (existing ? resolveParticipant(incomingParsed.participants, existing.targetName) : null);

  if (!resolvedTarget && incomingParsed.participants.length > 0) {
    const names = incomingParsed.participants.slice(0, 5).map((p) => p.name).join('、');
    warnings.push(`新记录里没找到「${options.targetName}」的发言，可从以下人员里确认：${names}`);
  }

  let resolvedSelf: string | null = null;
  if (options.selfName) {
    resolvedSelf = resolveParticipant(incomingParsed.participants, options.selfName);
    if (!resolvedSelf) {
      warnings.push(`新记录里没找到「${options.selfName}」，已把除 TA 以外的人都当作对话方`);
    }
  } else if (existing?.selfName) {
    resolvedSelf = resolveParticipant(incomingParsed.participants, existing.selfName) || existing.selfName;
  } else if (resolvedTarget) {
    const others = incomingParsed.participants.filter((p) => p.name !== resolvedTarget);
    if (others.length === 1) resolvedSelf = others[0].name;
  }

  const isTarget = (sender: string) => resolvedTarget !== null && sender === resolvedTarget;
  const isUser = (sender: string) =>
    resolvedSelf ? sender === resolvedSelf : resolvedTarget !== null && sender !== resolvedTarget;

  const existingTargetKeys = new Set<string>();
  const existingNoTimeTexts = new Set<string>();
  for (const line of existing?.targetLines || []) {
    existingTargetKeys.add(targetLineKey(line.t, line.text));
    if (!line.t) existingNoTimeTexts.add(line.text.trim());
  }

  const incomingTargetMessages = messages.filter((m) => isTarget(m.sender) && isTextMessage(m));
  const incomingSelfMessages = messages.filter((m) => isUser(m.sender) && isTextMessage(m));

  const newTargetMessages: ParsedChatMessage[] = [];
  let duplicateCount = 0;
  for (const msg of incomingTargetMessages) {
    const tIso = msg.hasTimestamp ? msg.timestamp.toISOString() : '';
    const trimmed = msg.content.trim();
    const isDup =
      existingTargetKeys.has(targetLineKey(tIso, trimmed)) ||
      (!tIso && existingNoTimeTexts.has(trimmed));
    if (isDup) {
      duplicateCount += 1;
    } else {
      newTargetMessages.push(msg);
      existingTargetKeys.add(targetLineKey(tIso, trimmed));
      if (!tIso) existingNoTimeTexts.add(trimmed);
    }
  }

  // 只把包含新增 TA 发言及其附近上下文的消息送去做增量记忆抽取，全量重复时返回空数组
  let newMessagesForMemory: ParsedChatMessage[] = [];
  if (newTargetMessages.length > 0) {
    if (!existing) {
      newMessagesForMemory = messages;
    } else {
      const timedNew = newTargetMessages.filter((m) => m.hasTimestamp).map((m) => m.timestamp.getTime());
      newMessagesForMemory = messages.filter((m) => {
        if (isTarget(m.sender) && isTextMessage(m)) {
          return newTargetMessages.includes(m);
        }
        if (!m.hasTimestamp) return true;
        const ts = m.timestamp.getTime();
        return timedNew.some((nt) => Math.abs(nt - ts) <= NEIGHBOR_WINDOW_MS);
      });
    }
  }

  const addedLines: CorpusLine[] = newTargetMessages.map((msg) => ({
    t: msg.hasTimestamp ? msg.timestamp.toISOString() : '',
    text: msg.content.trim(),
  }));

  const combinedLinesRaw = [...(existing?.targetLines || []), ...addedLines];
  const dedupedLinesMap = new Map<string, CorpusLine>();
  for (const line of combinedLinesRaw) {
    const key = targetLineKey(line.t, line.text);
    if (!dedupedLinesMap.has(key)) dedupedLinesMap.set(key, line);
  }
  const dedupedLines = Array.from(dedupedLinesMap.values()).sort((a, b) => {
    if (a.t && b.t) return a.t.localeCompare(b.t);
    if (a.t) return -1;
    if (b.t) return 1;
    return 0;
  });
  const targetLines = evenlySample(dedupedLines, CORPUS_TARGET_LINES_CAP);

  const incomingPairs = buildPairs(messages, isTarget, isUser);
  const combinedPairsMap = new Map<string, CorpusPair>();
  for (const pair of [...(existing?.pairs || []), ...incomingPairs]) {
    const key = pairKey(pair);
    if (!combinedPairsMap.has(key)) combinedPairsMap.set(key, pair);
  }
  const pairs = evenlySample(Array.from(combinedPairsMap.values()), CORPUS_PAIRS_CAP);

  const activeHours = existing?.stats.activeHours?.length === 24
    ? [...existing.stats.activeHours]
    : Array.from({ length: 24 }, () => 0);
  for (const msg of newTargetMessages) {
    if (msg.hasTimestamp) activeHours[msg.timestamp.getHours()] += 1;
  }

  const totalChars = dedupedLines.reduce((sum, line) => sum + Array.from(line.text).length, 0);
  const avgLen = dedupedLines.length ? Math.round(totalChars / dedupedLines.length) : 0;

  // 估算连发习惯：合并旧均值的近似轮次与新增轮次
  const newTurnInfo = computeAvgBubblesFromMessages(
    newMessagesForMemory.length > 0 ? newMessagesForMemory : newTargetMessages,
    isTarget
  );
  const existingTargetCount = existing?.stats.targetText ?? 0;
  const existingTurns =
    existing?.stats.avgBubblesPerTurn && existingTargetCount > 0
      ? Math.max(1, Math.round(existingTargetCount / existing.stats.avgBubblesPerTurn))
      : 0;
  const combinedTurns = existingTurns + newTurnInfo.turns;
  const combinedTargetTotal = existingTargetCount + newTargetMessages.length;
  const avgBubblesPerTurn = combinedTurns
    ? Number((combinedTargetTotal / combinedTurns).toFixed(2))
    : existing?.stats.avgBubblesPerTurn || 0;

  const newSelfCount = existing
    ? incomingSelfMessages.filter((m) => newMessagesForMemory.includes(m)).length
    : incomingSelfMessages.length;
  const combinedSelfTotal = (existing?.stats.selfText ?? 0) + newSelfCount;
  const combinedNonSystemNew = existing
    ? newMessagesForMemory.length
    : messages.length;
  const combinedTotal = (existing?.stats.total ?? 0) + combinedNonSystemNew;

  const targetTexts = targetLines.map((line) => line.text);
  const selfTexts = Array.from(
    new Set([
      ...pairs.map((p) => p.user),
      ...incomingSelfMessages.map((m) => m.content.trim()),
    ])
  ).slice(0, CORPUS_TARGET_LINES_CAP);

  const mergedFilenames = Array.from(
    new Set([...(existing?.source.filenames || []), ...(options.filenames || [])])
  ).filter(Boolean);

  const mergedCorpus: PersonaCorpus = {
    version: 1,
    source: {
      format: incomingParsed.format !== 'unknown' ? incomingParsed.format : existing?.source.format || 'unknown',
      importedAt: options.importedAt || new Date().toISOString(),
      filenames: mergedFilenames,
    },
    targetName: resolvedTarget || existing?.targetName || options.targetName,
    selfName: resolvedSelf || existing?.selfName || null,
    stats: {
      total: combinedTotal,
      targetText: combinedTargetTotal,
      selfText: combinedSelfTotal,
      dateRange: {
        start: minIso(existing?.stats.dateRange.start ?? null, incomingParsed.dateRange.start),
        end: maxIso(existing?.stats.dateRange.end ?? null, incomingParsed.dateRange.end),
      },
      activeHours,
      avgLen,
      avgBubblesPerTurn,
    },
    targetLines,
    pairs,
    catchphrases: extractCatchphrases(targetTexts, selfTexts),
    nicknamesForSelf: extractNicknamesForSelf(targetTexts, resolvedSelf || existing?.selfName || null),
  };

  return {
    mergedCorpus,
    addedTargetCount: newTargetMessages.length,
    duplicateCount,
    newMessagesForMemory,
    resolvedTarget,
    resolvedSelf,
    warnings,
  };
}

export function toCorpusSummary(corpus: PersonaCorpus): CorpusSummaryPayload {
  return {
    targetName: corpus.targetName,
    selfName: corpus.selfName,
    total: corpus.stats.total,
    targetText: corpus.stats.targetText,
    selfText: corpus.stats.selfText,
    dateRange: corpus.stats.dateRange,
    importedAt: corpus.source.importedAt,
    filenamesCount: corpus.source.filenames.length,
    catchphrases: corpus.catchphrases.slice(0, 8),
  };
}

function upsertSection(md: string, heading: string, bodyLines: string[]): string {
  const block = `${heading}\n${bodyLines.join('\n')}`;
  const start = md.indexOf(heading);
  if (start === -1) {
    const base = md.trimEnd();
    return `${base ? `${base}\n\n` : ''}${block}\n`;
  }
  const after = md.slice(start + heading.length);
  const next = after.match(/\n##\s+/);
  const end = next ? start + heading.length + (next.index ?? after.length) : md.length;
  const before = md.slice(0, start).trimEnd();
  const rest = md.slice(end).trimStart();
  return `${[before, block, rest].filter(Boolean).join('\n\n')}\n`;
}

function readSectionLines(md: string, heading: string): string[] {
  const start = md.indexOf(heading);
  if (start === -1) return [];
  const after = md.slice(start + heading.length);
  const next = after.match(/\n##\s+/);
  const end = next ? start + heading.length + (next.index ?? after.length) : md.length;
  return md
    .slice(start + heading.length, end)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '));
}

function mergeGroundedMemories(
  existingMd: string,
  existingStats: Record<string, MemoryStat>,
  newItems: ExtractedMemory[],
  forgotten?: ForgottenMemory[]
): { memoriesMd: string; memoryStats: Record<string, MemoryStat>; addedCount: number } {
  const existingLines = readSectionLines(existingMd, GROUNDED_MEMORY_HEADING);
  const nextStats = { ...existingStats };
  const keptLines = [...existingLines];
  let addedCount = 0;

  for (const item of newItems) {
    const line = renderMemoryLine(item);
    const key = memoryKey(line);
    const dup =
      Boolean(nextStats[key]) ||
      keptLines.some(
        (existing) =>
          memoryKey(existing) === key || textSimilarity(existing, line) >= 0.55
      );
    if (dup || isForgotten(item.event, forgotten)) continue;
    keptLines.push(line);
    nextStats[key] = {
      importance: Number((0.4 + (item.importance - 1) * 0.125).toFixed(2)),
      recallCount: 0,
    };
    addedCount += 1;
  }

  if (addedCount === 0) {
    return { memoriesMd: existingMd, memoryStats: existingStats, addedCount: 0 };
  }

  // 超出上限丢最早的，标为重要的留下
  let excess = keptLines.length - 40;
  const trimmedLines = keptLines.filter((l) => excess <= 0 || nextStats[memoryKey(l)]?.pinned || excess-- <= 0);
  const nextMd = upsertSection(existingMd, GROUNDED_MEMORY_HEADING, trimmedLines);
  return { memoriesMd: nextMd, memoryStats: nextStats, addedCount };
}

function computeCorpusTraitDeltas(
  current: PersonaTraitsSpec,
  corpus: PersonaCorpus,
  override?: Partial<Record<NumericTraitKey, number>>
): Partial<Record<NumericTraitKey, number>> {
  const deltas: Partial<Record<NumericTraitKey, number>> = {};
  if (corpus.stats.avgBubblesPerTurn >= 2.2) {
    deltas.extraversion = 0.04;
  } else if (corpus.stats.avgBubblesPerTurn > 0 && corpus.stats.avgBubblesPerTurn <= 1.2) {
    deltas.extraversion = -0.03;
  }
  const totalTimed = corpus.stats.activeHours.reduce((s, n) => s + n, 0);
  if (totalTimed >= 20) {
    const nightCount =
      corpus.stats.activeHours[23] +
      corpus.stats.activeHours[0] +
      corpus.stats.activeHours[1] +
      corpus.stats.activeHours[2];
    if (nightCount / totalTimed >= 0.25) {
      deltas.openness = 0.03;
    }
  }
  if (override) {
    for (const [k, v] of Object.entries(override)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        deltas[k as NumericTraitKey] = v;
      }
    }
  }
  // 没有明显信号时不触发无效变更
  if (Object.keys(deltas).length === 0 && current.openness) return {};
  return deltas;
}

function buildObservationLines(corpus: PersonaCorpus): string[] {
  const start = formatDay(corpus.stats.dateRange.start);
  const end = formatDay(corpus.stats.dateRange.end);
  const topHours = corpus.stats.activeHours
    .map((count, hour) => ({ count, hour }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map((item) => `${item.hour} 点`);
  const quotes = sampleRepresentativeLines(corpus.targetLines, { charBudget: 360, segments: 4 });
  const lines: string[] = [
    `- **语料概况**：累计 ${corpus.stats.targetText} 条 ${corpus.targetName} 的文字发言${
      start && end ? `（${start} ~ ${end}）` : ''
    }，平均每条 ${corpus.stats.avgLen} 字${
      corpus.stats.avgBubblesPerTurn ? `，每次接话约连发 ${corpus.stats.avgBubblesPerTurn} 条` : ''
    }。`,
  ];
  if (corpus.catchphrases.length > 0) {
    lines.push(
      `- **高频口头禅**：${corpus.catchphrases
        .slice(0, 8)
        .map((c) => `「${c.phrase}」(${c.count})`)
        .join('、')}`
    );
  }
  if (topHours.length > 0) {
    lines.push(`- **活跃时段**：常在 ${topHours.join('、')} 出现。`);
  }
  if (quotes.length > 0) {
    lines.push(`- **新增代表原话**：${quotes.slice(0, 3).map((q) => `「${q}」`).join(' / ')}`);
  }
  return lines;
}

/**
 * 为已有角色增量追加聊天记录：自动建快照 → 去重合并语料 → 只对新增片段抽记忆 →
 * 仅更新风格指纹与「补充观察」小节 + baselineTraits ±0.20 护栏微调性格。
 */
export async function appendChatLogToPersona(
  slug: string,
  input: AppendChatLogInput,
  options: AppendOptions = {}
): Promise<AppendResult> {
  const { signal, onStage, onWarning } = options;
  throwIfAborted(signal);

  const persona = await storageRepo.getPersona(slug);
  if (!persona) {
    throw new Error('找不到该角色');
  }

  const stageLog: AppendStage[] = [];
  const warnings: string[] = [];
  const pushWarning = (msg: string) => {
    warnings.push(msg);
    onWarning?.(msg);
  };
  const startedAt = new Map<AppendStageId, number>();
  const emit = (stage: AppendStage) => {
    const idx = stageLog.findIndex((item) => item.id === stage.id);
    if (idx === -1) stageLog.push(stage);
    else stageLog[idx] = stage;
    onStage?.({ ...stage });
  };
  const startStage = (id: AppendStageId, label: string, detail?: string) => {
    startedAt.set(id, Date.now());
    emit({ id, label, status: 'running', ms: 0, ...(detail ? { detail } : {}) });
  };
  const progressStage = (id: AppendStageId, detail: string) => {
    const cur = stageLog.find((item) => item.id === id);
    if (!cur) return;
    emit({ ...cur, ms: Date.now() - (startedAt.get(id) ?? Date.now()), detail });
  };
  const endStage = (id: AppendStageId, status: AppendStage['status'], detail?: string) => {
    const cur = stageLog.find((item) => item.id === id);
    if (!cur) return;
    emit({
      ...cur,
      status,
      ms: Date.now() - (startedAt.get(id) ?? Date.now()),
      ...(detail !== undefined ? { detail } : {}),
    });
  };

  // 1. 先自动创建回滚快照
  throwIfAborted(signal);
  startStage('snapshot', '创建备份快照');
  const snapshot = await storageRepo.createSnapshot(
    slug,
    '追加聊天记录前',
    input.chatLogFilenames?.[0] ? `导入 ${input.chatLogFilenames[0]}` : '补充聊天记录前自动备份',
    'auto'
  );
  endStage('snapshot', 'done', snapshot ? '已自动备份，可随时一键回滚' : undefined);

  // 2. 解析 + 去重合并语料
  throwIfAborted(signal);
  startStage('parse', '解析并去重合并语料');
  const rawParsed = parseChatLog(input.chatLogText || '', {
    filename: input.chatLogFilenames?.[0],
    forceFormat: input.forceFormat,
  });
  const parsedLog = filterParsedLogByDateRange(rawParsed, input.dateRange, pushWarning);
  const existingCorpus = await loadCorpus(slug);
  const merged = mergeCorpusData(existingCorpus, parsedLog, {
    targetName: input.targetSpeaker?.trim() || existingCorpus?.targetName || persona.name,
    selfName: input.selfName?.trim() || existingCorpus?.selfName || null,
    filenames: input.chatLogFilenames,
  });
  for (const w of merged.warnings) pushWarning(w);

  if (merged.mergedCorpus.stats.targetText === 0) {
    endStage('parse', 'failed', '没有找到 TA 的文字发言');
    throw new Error('没有找到 TA 的文字发言，请确认选中的说话人');
  }
  endStage(
    'parse',
    'done',
    `新增 ${merged.addedTargetCount} 条发言，跳过 ${merged.duplicateCount} 条重复`
  );

  // 3. 只对新增部分提取共同记忆
  throwIfAborted(signal);
  const settings = await storageRepo.getSettings();
  const llm = resolveLlmConfig(settings);
  // 只记下怎么改，保存时才作用到最新的记忆上：前面要几分钟，期间你可能删改过
  let applyMemories: (
    md: string,
    stats: Record<string, MemoryStat>,
    forgotten?: ForgottenMemory[]
  ) => { memoriesMd: string; memoryStats: Record<string, MemoryStat> } = (memoriesMd, memoryStats) => ({
    memoriesMd,
    memoryStats,
  });
  const spec = ensurePersonaSpec(persona.personaMd, persona.spec);
  let isLiveLLM = false;

  if (merged.addedTargetCount === 0) {
    startStage('memories', '提取新增共同记忆');
    pushWarning('没有检测到新增聊天内容，已跳过共同记忆提取');
    endStage('memories', 'skipped', '没有新增对话，已跳过');
  } else {
    startStage('memories', '提取新增共同记忆');
    const isTarget = (sender: string) =>
      merged.resolvedTarget !== null && sender === merged.resolvedTarget;
    const isSelf = (sender: string) =>
      merged.resolvedSelf ? sender === merged.resolvedSelf : sender !== merged.resolvedTarget;

    let extractedItems: ExtractedMemory[] = [];
    if (llm.canCall) {
      try {
        const chunks = buildMemoryChunks(merged.newMessagesForMemory);
        if (chunks.length > 0) {
          progressStage('memories', `正在读新增聊天（共 ${chunks.length} 段）`);
          let finished = 0;
          const mapped = await mapMemoryChunks(
            chunks,
            (chunk) =>
              chatCompletion(
                llm,
                [
                  {
                    role: 'system',
                    content: MEMORY_CHUNK_EXTRACT_PROMPT.replace(
                      /\{name\}/g,
                      merged.mergedCorpus.targetName
                    ),
                  },
                  { role: 'user', content: chunk.text },
                ],
                { purpose: 'distill', temperature: 0.3, timeoutMs: MEMORY_MAP_TIMEOUT_MS, signal }
              ),
            {
              concurrency: MEMORY_MAP_CONCURRENCY,
              signal,
              onChunkDone: () => {
                finished += 1;
                progressStage('memories', `已读完新增第 ${finished}/${chunks.length} 段`);
              },
            }
          );
          if (mapped.failedChunks.length > 0) {
            pushWarning(
              `新增聊天的记忆提取有 ${mapped.failedChunks.length}/${chunks.length} 段失败，已跳过`
            );
          }
          extractedItems = dedupeMemories(mapped.items);
          isLiveLLM = mapped.failedChunks.length < chunks.length;
        }
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw abortError();
        }
        pushWarning('模型调用失败，已改用离线规则补充客观摘要');
      }
    } else {
      onWarning?.('未配置模型网关或密钥，已改用离线规则增量更新');
    }

    if (extractedItems.length > 0) {
      const mergedMem = mergeGroundedMemories(persona.memoriesMd, spec.memoryStats ?? {}, extractedItems, spec.forgotten);
      const items = extractedItems;
      applyMemories = (md, stats, forgotten) => mergeGroundedMemories(md, stats, items, forgotten);
      endStage('memories', 'done', `新增合并 ${mergedMem.addedCount} 条共同记忆`);
    } else {
      const busiest = findBusiestDays(merged.newMessagesForMemory, isTarget);
      const newTargetTexts = merged.newMessagesForMemory
        .filter((m) => isTarget(m.sender) && isTextMessage(m))
        .map((m) => m.content.trim());
      const newSelfTexts = merged.newMessagesForMemory
        .filter((m) => isSelf(m.sender) && isTextMessage(m))
        .map((m) => m.content.trim());
      const topics = extractTopicWords(newTargetTexts, newSelfTexts, {
        exclude: merged.mergedCorpus.catchphrases.map((c) => c.phrase),
      });
      const summaryLines = [
        `- 新增 ${merged.addedTargetCount} 条 ${merged.mergedCorpus.targetName} 的发言`,
        ...(topics.length ? [`- 新增高频话题词：${topics.slice(0, 8).join('、')}`] : []),
        ...busiest.slice(0, 3).map(
          (d) => `- [${d.day}] 聊了 ${d.count} 条${d.quote ? `，说过：「${d.quote}」` : ''}`
        ),
      ];
      applyMemories = (md, stats, forgotten) => ({
        memoriesMd: upsertSection(
          md,
          OFFLINE_APPEND_HEADING,
          summaryLines.filter((l) => !isForgotten(l, forgotten))
        ),
        memoryStats: stats,
      });
      endStage('memories', 'done', '已补充新增语料客观摘要');
    }
  }

  // 4. 更新风格指纹、few-shot、「补充观察」小节与 baselineTraits ±0.20 护栏微调
  throwIfAborted(signal);
  startStage('style', '更新风格指纹与性格微调');
  const mergedCorpus = merged.mergedCorpus;
  const baseFp = buildFingerprintFromLines(
    mergedCorpus.targetLines.map((line) => line.text),
    'chatlog'
  );
  const fingerprint: StyleFingerprint = {
    ...baseFp,
    ...(mergedCorpus.catchphrases.length
      ? { catchphrases: mergedCorpus.catchphrases.slice(0, 8).map((c) => c.phrase) }
      : {}),
    ...(mergedCorpus.stats.avgBubblesPerTurn
      ? { avgBubblesPerTurn: mergedCorpus.stats.avgBubblesPerTurn }
      : {}),
    ...(mergedCorpus.stats.activeHours.some((v) => v > 0)
      ? { activeHours: mergedCorpus.stats.activeHours }
      : {}),
  };

  const realShots = selectFewShotsFromPairs(mergedCorpus.pairs, MAX_FEW_SHOTS);
  const existingShots = spec.mind?.fewShotExamples || [];
  const mergedShots = realShots.length
    ? [
        ...realShots,
        ...existingShots.filter(
          (oldShot) => !realShots.some((real) => real.user === oldShot.user)
        ),
      ].slice(0, MAX_FEW_SHOTS)
    : existingShots;
  const baseTraits: PersonaTraitsSpec = spec.traits || {
    openness: 0.5,
    conscientiousness: 0.5,
    extraversion: 0.5,
    agreeableness: 0.5,
    neuroticism: 0.5,
    emotionalStability: 0.5,
    recoveryRate: 0.5,
    source: 'heuristic',
  };
  const baseMind = spec.mind || inferPersonaMind(persona.personaMd, persona.profile, baseTraits);
  const nextMind: PersonaMindSpec | undefined =
    mergedShots.length > 0 ? { ...baseMind, fewShotExamples: mergedShots } : spec.mind;
  const baselineTraits = spec.baselineTraits ?? { ...baseTraits };
  const candidateDeltas = computeCorpusTraitDeltas(baseTraits, mergedCorpus, input.traitDeltas);
  const traitResult = applySmoothTraitDeltas(baseTraits, candidateDeltas, baselineTraits);

  const nextPersonaMd =
    merged.addedTargetCount > 0
      ? upsertSection(persona.personaMd, OBSERVATION_HEADING, buildObservationLines(mergedCorpus))
      : persona.personaMd;

  const nextImpression =
    !spec.userImpression?.nickname && mergedCorpus.nicknamesForSelf.length > 0
      ? {
          ...(spec.userImpression || { observedHabits: [] }),
          nickname: mergedCorpus.nicknamesForSelf[0],
        }
      : spec.userImpression;

  endStage(
    'style',
    'done',
    traitResult.changedKeys.length > 0
      ? `已重算指纹与示例，微调 ${traitResult.changedKeys.length} 项性格参数`
      : '已重算全部说话指纹与真实对话示例'
  );

  // 5. 保存角色与本地 corpus.json
  throwIfAborted(signal);
  startStage('save', '保存角色与本地语料');
  const updatedRecord: PersonaRecord = {
    ...persona,
    personaMd: nextPersonaMd,
    spec: {
      ...spec,
      fingerprint,
      traits: traitResult.traits,
      baselineTraits,
      ...(nextMind ? { mind: nextMind } : {}),
      ...(nextImpression ? { userImpression: nextImpression } : {}),
    },
    updatedAt: new Date().toISOString(),
  };

  const saved =
    (await storageRepo.updatePersona(persona.slug, (fresh) => {
      const forgotten = fresh.spec?.forgotten;
      const { memoriesMd, memoryStats } = applyMemories(fresh.memoriesMd, fresh.spec?.memoryStats ?? {}, forgotten);
      return { ...updatedRecord, memoriesMd, spec: { ...updatedRecord.spec!, memoryStats, forgotten } };
    })) ?? updatedRecord;
  try {
    await saveCorpus(slug, mergedCorpus);
  } catch {
    pushWarning('聊天语料包保存失败，但角色人设与记忆已更新');
  }
  endStage('save', 'done');

  return {
    persona: saved,
    snapshot,
    isLiveLLM,
    addedTargetCount: merged.addedTargetCount,
    duplicateCount: merged.duplicateCount,
    corpusSummary: toCorpusSummary(mergedCorpus),
    stageLog,
    warnings,
  };
}
