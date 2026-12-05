import type { ChatFormatParser, DraftMessage } from '../types';
import { isSystemMessage } from '../normalize';
import { detectMessageType, mapMessageType, parseTimestamp } from './shared';

/**
 * WeChatMsg / 留痕 的 CSV 导出：列名大小写不敏感，按列名找列。
 * 常见列：IsSender, StrContent, StrTime, NickName, Sender（群聊里的发言人）, Type
 */

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field.length === 0) {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim().length > 0));
}

function normalizeHeader(value: string): string {
  return value
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[\s_-]/g, '');
}

const TIME_KEYS = ['strtime', 'time', 'msgtime', 'createtime', 'createdat', 'timestamp', 'date'];
const CONTENT_KEYS = ['strcontent', 'content', 'message', 'msg', 'text'];
/**
 * 「说话的人」列优先：群聊导出里 NickName 每行都是群名，Sender 才是真正发言的人。
 * 单聊里 Sender 可能为空，这时再退回昵称类列。
 */
const SPEAKER_KEYS = ['sender', 'from', 'speaker'];
const NAME_KEYS = ['nickname', 'name', 'username', 'remark', 'talker'];
const TYPE_KEYS = ['type', 'msgtype'];
const SELF_KEYS = ['issender', 'isself', 'issend', 'isfromme'];

function findColumn(headers: string[], keys: string[]): number {
  for (const key of keys) {
    const index = headers.indexOf(key);
    if (index !== -1) return index;
  }
  return -1;
}

function isCsvHeader(line: string): boolean {
  const headers = line.split(',').map(normalizeHeader);
  return (
    headers.includes('strcontent') ||
    (headers.includes('issender') && headers.some((header) => CONTENT_KEYS.includes(header)))
  );
}

export const wechatCsvParser: ChatFormatParser = {
  format: 'wechat-csv',

  sniff(sample: string, filename?: string): number {
    const firstLine = sample.split('\n').find((line) => line.trim()) || '';
    if (isCsvHeader(firstLine)) return 0.98;
    if (filename?.toLowerCase().endsWith('.csv') && firstLine.includes(',')) return 0.45;
    return 0;
  },

  parse(text: string) {
    const rows = parseCsvRows(text);
    const warnings: string[] = [];
    if (rows.length < 2) return { messages: [], warnings: ['CSV 里没有数据行'] };

    const headers = rows[0].map(normalizeHeader);
    const timeIndex = findColumn(headers, TIME_KEYS);
    const contentIndex = findColumn(headers, CONTENT_KEYS);
    const speakerIndex = findColumn(headers, SPEAKER_KEYS);
    const nameIndex = findColumn(headers, NAME_KEYS);
    const typeIndex = findColumn(headers, TYPE_KEYS);
    const selfIndex = findColumn(headers, SELF_KEYS);

    if (contentIndex === -1) {
      return { messages: [], warnings: ['CSV 里找不到内容列（StrContent/content）'] };
    }

    const messages: DraftMessage[] = [];
    let skipped = 0;
    for (const cells of rows.slice(1)) {
      const content = (cells[contentIndex] || '').trim();
      if (!content) {
        skipped += 1;
        continue;
      }
      const isSelf =
        selfIndex !== -1 &&
        ['1', 'true', 'yes'].includes((cells[selfIndex] || '').trim().toLowerCase());
      const speaker = speakerIndex !== -1 ? (cells[speakerIndex] || '').trim() : '';
      const rawSender = speaker || (nameIndex !== -1 ? (cells[nameIndex] || '').trim() : '');
      // 单聊 CSV 的「昵称」列每行都是对方的名字，必须用「是否本人发送」区分双方
      const sender = selfIndex !== -1 ? (isSelf ? '我' : rawSender || '对方') : rawSender || '对方';
      const rawType = typeIndex !== -1 ? (cells[typeIndex] || '').trim() : '';
      const isSystemType = rawType === '10000' || rawType === '10002';
      messages.push({
        sender,
        content,
        at: timeIndex !== -1 ? parseTimestamp(cells[timeIndex] || '') : null,
        type: rawType ? mapMessageType(rawType) : detectMessageType(content),
        isSystem: isSystemType || isSystemMessage(content),
      });
    }

    if (skipped > 0) warnings.push(`有 ${skipped} 行没有内容已跳过`);
    return { messages, warnings };
  },
};
