import { textSimilarity } from '@/lib/persona/learned';
import { memoryKey } from '@/lib/persona/memory-lifecycle';
import type { MemoryStat } from '@/lib/persona/spec';
import type { MemoryChunk } from './chunks';
import type { PersonaCorpus } from './types';

/**
 * 共同记忆 map-reduce 的规则部分：解析每段的抽取结果、去重排序、渲染成可检索的记忆行。
 * 调模型的部分在 distiller 里，这里全是纯函数，方便测试。
 */

export interface ExtractedMemory {
  /** YYYY-MM-DD；记录没有时间时为空串 */
  date: string;
  event: string;
  feeling?: string;
  /** 1~5 */
  importance: number;
  quote?: string;
}

export const GROUNDED_MEMORY_HEADING = '## 6. 聊天记录里真实发生过的事';
const MAX_ITEMS_PER_CHUNK = 8;
const DEDUPE_SIMILARITY = 0.5;

function extractJsonArray(raw: string): unknown[] | null {
  const stripped = (raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const attempts = [stripped, stripped.match(/\[[\s\S]*\]/)?.[0], stripped.match(/\{[\s\S]*\}/)?.[0]];
  for (const attempt of attempts) {
    if (!attempt) continue;
    try {
      const parsed = JSON.parse(attempt) as unknown;
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object') {
        const list = (parsed as Record<string, unknown>).memories ?? (parsed as Record<string, unknown>).items;
        if (Array.isArray(list)) return list;
      }
    } catch {
      // 继续尝试下一种写法
    }
  }
  return null;
}

function cleanString(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, max) : '';
}

/** 解析一段的模型输出；格式不对返回 null（视为这段失败），空数组是合法的「这段没什么可记」 */
export function parseMemoryItems(raw: string): ExtractedMemory[] | null {
  const list = extractJsonArray(raw);
  if (!list) return null;
  const items: ExtractedMemory[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const event = cleanString(rec.event, 80);
    if (Array.from(event).length < 4) continue;
    const dateMatch = cleanString(rec.date, 20).match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
    const date = dateMatch
      ? `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`
      : '';
    const importanceRaw = Number(rec.importance);
    const importance = Number.isFinite(importanceRaw) ? Math.max(1, Math.min(5, Math.round(importanceRaw))) : 3;
    const feeling = cleanString(rec.feeling, 30);
    const quote = cleanString(rec.quote, 40);
    items.push({ date, event, importance, ...(feeling ? { feeling } : {}), ...(quote ? { quote } : {}) });
    if (items.length >= MAX_ITEMS_PER_CHUNK) break;
  }
  return items;
}

export interface MapMemoryOptions {
  concurrency?: number;
  signal?: AbortSignal;
  /** 每段完成（成功或失败）后回调，用于进度显示 */
  onChunkDone?: (info: { index: number; total: number; ok: boolean }) => void;
}

export interface MapMemoryResult {
  items: ExtractedMemory[];
  failedChunks: number[];
}

function abortError(): Error {
  const error = new Error('蒸馏已取消');
  error.name = 'AbortError';
  return error;
}

/**
 * map：每段调用一次 extract，并发受限；某段失败（抛错或输出格式不对）只跳过该段。
 * signal 中止后不再发起新的调用，并抛出 AbortError。
 */
export async function mapMemoryChunks(
  chunks: MemoryChunk[],
  extract: (chunk: MemoryChunk, index: number) => Promise<string>,
  options: MapMemoryOptions = {}
): Promise<MapMemoryResult> {
  const concurrency = Math.max(1, options.concurrency ?? 3);
  const results: Array<ExtractedMemory[] | null> = new Array(chunks.length).fill(null);
  let next = 0;

  const worker = async () => {
    while (next < chunks.length) {
      if (options.signal?.aborted) return;
      const index = next;
      next += 1;
      let ok = false;
      try {
        const raw = await extract(chunks[index], index);
        const parsed = parseMemoryItems(raw);
        if (parsed) {
          results[index] = parsed;
          ok = true;
        }
      } catch {
        ok = false;
      }
      if (options.signal?.aborted) return;
      options.onChunkDone?.({ index, total: chunks.length, ok });
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, () => worker()));
  if (options.signal?.aborted) throw abortError();

  const failedChunks: number[] = [];
  const items: ExtractedMemory[] = [];
  results.forEach((result, index) => {
    if (result === null) failedChunks.push(index);
    else items.push(...result);
  });
  return { items, failedChunks };
}

/** reduce 的规则部分：同一天且事件相近的合并（保留更重要的那条），再按重要度、时间排序 */
export function dedupeMemories(items: ExtractedMemory[]): ExtractedMemory[] {
  const kept: ExtractedMemory[] = [];
  for (const item of items) {
    const duplicateIndex = kept.findIndex(
      (existing) =>
        (existing.date === item.date || !existing.date || !item.date) &&
        textSimilarity(existing.event, item.event) >= DEDUPE_SIMILARITY
    );
    if (duplicateIndex === -1) {
      kept.push(item);
    } else if (item.importance > kept[duplicateIndex].importance) {
      kept[duplicateIndex] = item;
    }
  }
  return kept.sort(
    (a, b) => b.importance - a.importance || (a.date || '9999').localeCompare(b.date || '9999')
  );
}

export function renderMemoryLine(item: ExtractedMemory): string {
  const datePart = item.date ? `[${item.date}] ` : '';
  const feelingPart = item.feeling ? `（${item.feeling}）` : '';
  const quotePart = item.quote ? ` 原话：「${item.quote}」` : '';
  return `- ${datePart}${item.event}${feelingPart}${quotePart}`;
}

/** 把最重要的若干条记忆按时间顺序写成 memories.md 的一个固定小节，并生成对应的 memoryStats */
export function buildGroundedMemorySection(
  items: ExtractedMemory[],
  max = 24
): { section: string; lines: string[]; stats: Record<string, MemoryStat> } {
  const top = items
    .slice(0, max)
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  const lines = top.map(renderMemoryLine);
  const stats: Record<string, MemoryStat> = {};
  top.forEach((item, index) => {
    // 1~5 映射到 0.4~0.9，与对话中自动沉淀记忆的重要度刻度一致
    stats[memoryKey(lines[index])] = { importance: Number((0.4 + (item.importance - 1) * 0.125).toFixed(2)), recallCount: 0 };
  });
  const section = lines.length ? `${GROUNDED_MEMORY_HEADING}\n${lines.join('\n')}` : '';
  return { section, lines, stats };
}

function formatDay(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 离线（没有模型）时的共同记忆：只写记录里能直接统计出来的客观事实，不编造任何事件。
 */
export function buildOfflineMemoriesMd(params: {
  name: string;
  basicInfo?: string;
  corpus: PersonaCorpus;
  /** 消息最多的几天：{ day: 'YYYY-MM-DD', count, quote? } */
  busiestDays: Array<{ day: string; count: number; quote?: string }>;
  /** 双方都常提到的词 */
  topicWords: string[];
}): string {
  const { name, corpus } = params;
  const start = formatDay(corpus.stats.dateRange.start);
  const end = formatDay(corpus.stats.dateRange.end);
  const lines: string[] = [`# 共同记忆 — ${name}`, '', '## 1. 关系时间线与背景'];
  if (params.basicInfo?.trim()) lines.push(`- **关系背景**：${params.basicInfo.trim()}`);
  if (start && end) {
    lines.push(`- **聊天记录跨度**：${start} 到 ${end}，共 ${corpus.stats.total} 条消息，其中 ${name} 说了 ${corpus.stats.targetText} 条`);
  } else {
    lines.push(`- **聊天记录**：共 ${corpus.stats.total} 条消息，其中 ${name} 说了 ${corpus.stats.targetText} 条（原文没有时间）`);
  }
  if (corpus.nicknamesForSelf.length) {
    lines.push(`- **${name} 对我的称呼**：${corpus.nicknamesForSelf.map((nick) => `「${nick}」`).join('、')}`);
  }

  lines.push('', '## 2. 语言暗号与真实片段');
  if (corpus.catchphrases.length) {
    lines.push(`- **${name} 的口头禅**：${corpus.catchphrases.slice(0, 8).map((item) => `「${item.phrase}」`).join('、')}`);
  }
  if (params.topicWords.length) {
    lines.push(`- **我们最常聊到的词**：${params.topicWords.slice(0, 10).join('、')}`);
  }

  if (params.busiestDays.length) {
    lines.push('', '## 3. 聊得最多的几天');
    for (const day of params.busiestDays) {
      lines.push(`- [${day.day}] 那天聊了 ${day.count} 条${day.quote ? `，${name} 说过：「${day.quote}」` : ''}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
