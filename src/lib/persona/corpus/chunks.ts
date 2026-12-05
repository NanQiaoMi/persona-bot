import type { ParsedChatMessage } from '@/lib/parsers';

/**
 * 共同记忆抽取用的时间分段：把完整对话（双方都要、带时间）切成每段 ≤ maxChars 字的块。
 * 以「天」为最小单位拼块，一天太长时再按行切开；块数超过上限时，
 * 把时间轴均分成 maxChunks 个区间，每个区间挑消息最密集的那块。
 */

export interface MemoryChunk {
  /** 块内第一条/最后一条消息的 ISO 时间；原文没有时间时为 null */
  start: string | null;
  end: string | null;
  messageCount: number;
  text: string;
}

export interface ChunkOptions {
  maxChars?: number;
  maxChunks?: number;
  /** 单条消息最多保留多少字，默认 200 */
  maxLineChars?: number;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatLine(message: ParsedChatMessage, maxLineChars: number): string {
  const content = message.content.replace(/\s*\n\s*/g, ' / ').slice(0, maxLineChars);
  if (!message.hasTimestamp) return `${message.sender}: ${content}`;
  const d = message.timestamp;
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `[${stamp}] ${message.sender}: ${content}`;
}

function dayKey(message: ParsedChatMessage): string {
  if (!message.hasTimestamp) return 'no-time';
  const d = message.timestamp;
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

interface DraftChunk {
  lines: string[];
  chars: number;
  first: ParsedChatMessage;
  last: ParsedChatMessage;
}

export function buildMemoryChunks(messages: ParsedChatMessage[], options: ChunkOptions = {}): MemoryChunk[] {
  const maxChars = options.maxChars ?? 6000;
  const maxChunks = options.maxChunks ?? 12;
  const maxLineChars = options.maxLineChars ?? 200;

  const usable = messages.filter((message) => !message.isSystem && message.content.trim());
  if (usable.length === 0 || maxChunks <= 0) return [];

  // 1. 按天分组（没有时间的记录按每 80 条一组，模拟「一段时间」）
  const days: ParsedChatMessage[][] = [];
  let currentKey = '';
  let noTimeCount = 0;
  for (const message of usable) {
    let key = dayKey(message);
    if (key === 'no-time') {
      key = `no-time-${Math.floor(noTimeCount / 80)}`;
      noTimeCount += 1;
    }
    if (key !== currentKey || days.length === 0) {
      days.push([]);
      currentKey = key;
    }
    days[days.length - 1].push(message);
  }

  // 2. 把相邻的天拼成不超过 maxChars 的块；单天超长就在天内断开
  const drafts: DraftChunk[] = [];
  let draft: DraftChunk | null = null;
  const flush = () => {
    if (draft && draft.lines.length > 0) drafts.push(draft);
    draft = null;
  };
  for (const day of days) {
    const dayLines = day.map((message) => formatLine(message, maxLineChars));
    const dayChars = dayLines.reduce((sum, line) => sum + line.length + 1, 0);
    if (draft && (draft as DraftChunk).chars + dayChars > maxChars) flush();
    day.forEach((message, index) => {
      const line = dayLines[index];
      const cost = line.length + 1;
      if (draft && draft.chars + cost > maxChars) flush();
      if (!draft) draft = { lines: [], chars: 0, first: message, last: message };
      draft.lines.push(line);
      draft.chars += cost;
      draft.last = message;
    });
  }
  flush();

  // 3. 超过上限时：时间轴均分成 maxChunks 个区间，每个区间挑消息最多的块
  let selected = drafts;
  if (drafts.length > maxChunks) {
    selected = [];
    const binSize = drafts.length / maxChunks;
    for (let bin = 0; bin < maxChunks; bin += 1) {
      const from = Math.floor(bin * binSize);
      const to = Math.max(from + 1, Math.floor((bin + 1) * binSize));
      const candidates = drafts.slice(from, to);
      const densest = candidates.reduce((best, item) => (item.lines.length > best.lines.length ? item : best));
      selected.push(densest);
    }
  }

  return selected.map((chunk) => ({
    start: chunk.first.hasTimestamp ? chunk.first.timestamp.toISOString() : null,
    end: chunk.last.hasTimestamp ? chunk.last.timestamp.toISOString() : null,
    messageCount: chunk.lines.length,
    text: chunk.lines.join('\n'),
  }));
}
