/**
 * 记忆逐条管理。memories.md 仍是一整篇文本，这里把每个非标题行当成一条，
 * 修改、删除只动那一行，其余内容（空行、标题、写法）一字不变。
 */
import { memoryKey, baseImportance } from '@/lib/persona/memory-lifecycle';
import { memoryBody } from '@/lib/persona/memory-retrieval';
import { textContainment, textSimilarity } from '@/lib/persona/learned';
import type { ForgottenMemory, MemorySource, MemoryStat } from '@/lib/persona/spec';

export interface MemoryItem {
  /** 第几行，和 raw 一起定位；期间被自动整理改过也不会改错行 */
  line: number;
  raw: string;
  /** 去掉列表符号和日期标签的正文 */
  text: string;
  /** 行首方括号里的内容，一般是日期 */
  label?: string;
  section: string;
  pinned: boolean;
  source?: MemorySource;
}

export const MEMORY_TEXT_MAX = 300;
export const FORGOTTEN_MAX = 200;
export const NO_SECTION = '未分类';

const HEADING = /^\s*(#{1,6})\s+(.*?)\s*$/;
const PREFIX = /^(\s*(?:(?:[-*+]|\d+\.)\s+)?)(\[[^\]]*\](?!\()\s*)?/;

export function parseMemoryItems(md: string, stats: Record<string, MemoryStat> = {}): MemoryItem[] {
  let section = NO_SECTION;
  return (md || '').split('\n').flatMap((raw, line) => {
    const heading = raw.match(HEADING);
    if (heading) {
      // 整篇的大标题不算分类；「## 4. 」里的序号不显示
      section = heading[1].length === 1 ? NO_SECTION : heading[2].replace(/^\d+[.、]\s*/, '') || NO_SECTION;
      return [];
    }
    const [prefix, , label] = raw.match(PREFIX)!;
    const text = raw.slice(prefix.length).trim();
    if (!text || /^([-*_])\1{2,}$/.test(raw.trim())) return [];
    const stat = stats[memoryKey(raw)];
    // 灵魂包可能是别处来的，形状不对就当没有
    const source = typeof stat?.source?.quote === 'string' && stat.source.quote ? stat.source : undefined;
    return [
      {
        line,
        raw,
        text,
        ...(label ? { label: label.trim().slice(1, -1) } : {}),
        section,
        pinned: Boolean(stat?.pinned),
        ...(source ? { source } : {}),
      },
    ];
  });
}

export interface MemoryState {
  memoriesMd: string;
  stats: Record<string, MemoryStat>;
  forgotten: ForgottenMemory[];
}

export type MemoryAction =
  | { action: 'edit'; line: number; raw: string; text: string }
  | { action: 'delete'; line: number; raw: string }
  | { action: 'pin'; line: number; raw: string }
  | { action: 'unpin'; line: number; raw: string }
  /** restore：放回记忆；allow：只是允许以后再记 */
  | { action: 'restore'; id: string }
  | { action: 'allow'; id: string };

/** 原行还在原处就用它；被挪动过时，只有唯一一行相同才认 */
function locate(lines: string[], line: number, raw: string): number {
  if (lines[line] === raw) return line;
  const first = lines.indexOf(raw);
  return first !== -1 && lines.indexOf(raw, first + 1) === -1 ? first : -1;
}

function cleanText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:#{1,6}\s+|[-*+]\s+)+/, '')
    .slice(0, MEMORY_TEXT_MAX)
    .trim();
}

function insertInto(md: string, section: string | undefined, raw: string): string {
  const lines = md.split('\n');
  const start = section ? lines.findIndex((l) => l.trim() === section) : -1;
  if (start === -1) return `${md.trimEnd()}${md.trim() ? '\n\n' : ''}${section ? `${section}\n` : ''}${raw}\n`;
  let end = start + 1;
  while (end < lines.length && !HEADING.test(lines[end])) end += 1;
  while (end > start + 1 && !lines[end - 1].trim()) end -= 1;
  lines.splice(end, 0, raw);
  return lines.join('\n');
}

/** 执行一次操作；出错返回能直接显示的说明 */
export function applyMemoryAction(
  state: MemoryState,
  act: MemoryAction,
  now: Date,
  newId: () => string
): MemoryState | { error: string } {
  if (act.action === 'restore' || act.action === 'allow') {
    const entry = state.forgotten.find((f) => f.id === act.id);
    if (!entry) return { error: '这条已经不在了' };
    const forgotten = state.forgotten.filter((f) => f !== entry);
    const back = act.action === 'restore' && entry.raw && !state.memoriesMd.split('\n').includes(entry.raw);
    const stats = back && entry.stat ? { ...state.stats, [memoryKey(entry.raw!)]: entry.stat } : state.stats;
    return { stats, forgotten, memoriesMd: back ? insertInto(state.memoriesMd, entry.section, entry.raw!) : state.memoriesMd };
  }

  const lines = state.memoriesMd.split('\n');
  const at = locate(lines, act.line, act.raw);
  if (at === -1 || !parseMemoryItems(state.memoriesMd).some((i) => i.line === at)) {
    return { error: '这条记忆刚刚变过了，已经刷新，请再看一眼' };
  }
  const raw = lines[at];
  const key = memoryKey(raw);
  const stats = { ...state.stats };
  const stat = stats[key] ?? { importance: baseImportance(raw), recallCount: 0 };

  if (act.action === 'pin' || act.action === 'unpin') {
    stats[key] = { ...stat, pinned: act.action === 'pin' };
    return { ...state, stats };
  }

  const forget = (extra: Partial<ForgottenMemory>) =>
    [
      ...state.forgotten.filter((f) => f.text !== memoryBody(raw)),
      { id: newId(), text: memoryBody(raw), at: now.toISOString(), ...extra },
    ].slice(-FORGOTTEN_MAX);
  const usedElsewhere = lines.some((l, i) => i !== at && memoryKey(l) === key);

  if (act.action === 'delete') {
    if (!usedElsewhere) delete stats[key];
    const section = lines.slice(0, at).findLast((l) => HEADING.test(l))?.trim();
    lines.splice(at, 1);
    return { memoriesMd: lines.join('\n'), stats, forgotten: forget({ raw, stat, ...(section ? { section } : {}) }) };
  }

  const text = cleanText(act.text);
  if (!text) return { error: '内容不能为空，要去掉它请用删除' };
  const prefix = raw.match(PREFIX)![0];
  const next = `${prefix}${text}${raw.endsWith('\r') ? '\r' : ''}`;
  if (next === raw) return state;
  lines[at] = next;
  const nextKey = memoryKey(next);
  if (nextKey === key) return { ...state, memoriesMd: lines.join('\n') };
  if (!usedElsewhere) delete stats[key];
  stats[nextKey] = stat;
  // 旧说法也不再记，否则下次整理会照着聊天原文把它写回来
  return { memoriesMd: lines.join('\n'), stats, forgotten: forget({ edited: true }) };
}

const NEGATIVE = /不|没|别|戒|讨厌/;

/**
 * 这句是不是你要求不再记的（换个说法也算）。
 * 意思相反的不算：删掉「喜欢喝冰美式」后，「不喝冰美式了」仍然可以记。
 */
export function isForgotten(text: string, forgotten: ForgottenMemory[] = []): boolean {
  const body = memoryBody(text);
  const key = memoryKey(text);
  return forgotten.some((f) => {
    if (memoryKey(f.text) === key) return true;
    if (NEGATIVE.test(f.text) !== NEGATIVE.test(body)) return false;
    return textSimilarity(f.text, body) >= 0.55 || textContainment(f.text, body) >= 0.7;
  });
}

/** 去掉你删过的行（正文完全相同才算；改过的旧说法不动）。回滚旧版本、导出旧版本时用 */
export function dropForgottenLines(md: string, forgotten: ForgottenMemory[] = []): string {
  if (forgotten.length === 0) return md;
  const keys = new Set(forgotten.filter((f) => !f.edited).map((f) => memoryKey(f.text)));
  const drop = new Set(parseMemoryItems(md).filter((i) => keys.has(memoryKey(i.raw))).map((i) => i.line));
  return drop.size === 0 ? md : md.split('\n').filter((_, i) => !drop.has(i)).join('\n');
}

/** 整理时告诉模型哪些不能再写 */
export function buildForgottenHint(forgotten: ForgottenMemory[] = []): string {
  if (forgotten.length === 0) return '';
  return `\n用户要求不要再记的内容（换个说法也不要写进 memories、habits 或 userImpression）：\n${forgotten
    .slice(-30)
    .map((f) => `- ${f.text.slice(0, 60)}`)
    .join('\n')}\n`;
}
