import type { ChatFormatParser, DraftMessage } from '../types';
import { isSystemMessage } from '../normalize';
import { detectMessageType, parseTimestamp } from './shared';

/**
 * 通用 JSON：数组或 { messages: [] }，字段名自适应。
 * sender|from|name|nickname|talker, content|text|message|msg, time|timestamp|date|createTime
 */

type JsonRecord = Record<string, unknown>;

const SENDER_KEYS = ['sender', 'from', 'name', 'nickname', 'talker', 'author', 'user'];
const CONTENT_KEYS = ['content', 'text', 'message', 'msg', 'body'];
const TIME_KEYS = ['time', 'timestamp', 'date', 'createtime', 'createdat', 'ts'];

function pickString(record: JsonRecord, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (typeof value === 'number') return String(value);
  }
  return '';
}

function pickRaw(record: JsonRecord, keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) return record[key];
  }
  return undefined;
}

function extractContent(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('');
  }
  if (value && typeof value === 'object' && 'text' in value) {
    return String((value as { text?: unknown }).text ?? '');
  }
  return '';
}

function readMessages(text: string): JsonRecord[] | null {
  try {
    const data = JSON.parse(text) as unknown;
    if (Array.isArray(data)) return data.filter((item): item is JsonRecord => Boolean(item) && typeof item === 'object');
    if (data && typeof data === 'object') {
      const record = data as JsonRecord;
      const list = record.messages ?? record.data ?? record.chat;
      if (Array.isArray(list)) {
        return list.filter((item): item is JsonRecord => Boolean(item) && typeof item === 'object');
      }
    }
    return null;
  } catch {
    return null;
  }
}

function looksLikeChatRecord(record: JsonRecord): boolean {
  const hasContent = CONTENT_KEYS.some((key) => record[key] !== undefined);
  const hasSender = SENDER_KEYS.some((key) => record[key] !== undefined);
  return hasContent && hasSender;
}

export const genericJsonParser: ChatFormatParser = {
  format: 'generic-json',

  sniff(sample: string, filename?: string): number {
    const records = readMessages(sample);
    if (!records || records.length === 0) return 0;
    const hits = records.filter(looksLikeChatRecord).length;
    if (hits === 0) return 0;
    const ratio = hits / records.length;
    return Math.min(0.9, 0.45 + ratio * 0.35 + (filename?.toLowerCase().endsWith('.json') ? 0.05 : 0));
  },

  parse(text: string) {
    const records = readMessages(text);
    if (!records) return { messages: [], warnings: ['不是可识别的 JSON 聊天记录'] };

    const messages: DraftMessage[] = [];
    const warnings: string[] = [];
    let skipped = 0;

    for (const record of records) {
      const content = extractContent(pickRaw(record, CONTENT_KEYS)).trim();
      const sender = pickString(record, SENDER_KEYS).trim();
      if (!content || !sender) {
        skipped += 1;
        continue;
      }
      const rawTime = pickRaw(record, TIME_KEYS);
      const at =
        typeof rawTime === 'number'
          ? rawTime > 1e12
            ? rawTime
            : rawTime * 1000
          : typeof rawTime === 'string'
            ? parseTimestamp(rawTime)
            : null;
      messages.push({
        sender,
        content,
        at,
        type: detectMessageType(content),
        isSystem: record.isSystem === true || isSystemMessage(content),
      });
    }

    if (skipped > 0) warnings.push(`有 ${skipped} 条记录缺少发送人或内容已跳过`);
    return { messages, warnings };
  },
};
