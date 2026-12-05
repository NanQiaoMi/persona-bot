import type { ParsedMessage } from '../types';

const MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/**
 * 解析各种导出里的时间写法，返回毫秒时间戳；解析不了返回 null（调用方继承上一条时间，
 * 绝不用 new Date() 假装是「刚刚」）。
 */
export function parseTimestamp(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;

  // 纯时间戳：10 位当秒，13 位当毫秒
  if (/^\d{10}$/.test(text)) return Number(text) * 1000;
  if (/^\d{13}$/.test(text)) return Number(text);

  let normalized = text
    .replace(/年|月/g, '-')
    .replace(/日/g, ' ')
    .replace(/时/g, ':')
    .replace(/分/g, '')
    .replace(/秒/g, '')
    .replace(/：/g, ':')
    .replace(/\s+/g, ' ')
    .trim();

  // 中文 12 小时制：下午3:05 / 晚上8:30 / 凌晨12:10
  normalized = normalized.replace(
    /(凌晨|早上|上午|中午|下午|晚上)\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/g,
    (_match, period: string, hourText: string, minute: string, second?: string) => {
      let hour = Number(hourText);
      if ((period === '下午' || period === '晚上') && hour < 12) hour += 12;
      if ((period === '凌晨' || period === '早上' || period === '上午') && hour === 12) hour = 0;
      if (period === '中午' && hour < 11) hour += 12;
      return `${String(hour).padStart(2, '0')}:${minute}${second ? `:${second}` : ''}`;
    }
  );

  // ISO 带时区（2024-03-01T10:00:00+08:00 / ...Z）必须交给 Date.parse，不能按本地时间拆
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const parsed = Date.parse(text);
    if (!Number.isNaN(parsed)) return parsed;
  }

  // 2024-03-01 10:00[:00] / 2024/3/1 10:00
  const ymd = normalized.match(
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?/
  );
  if (ymd) {
    const [year, month, day, hour, minute, second] = [
      Number(ymd[1]),
      Number(ymd[2]),
      Number(ymd[3]),
      Number(ymd[4]),
      Number(ymd[5]),
      Number(ymd[6] || 0),
    ];
    if (
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > 31 ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    ) {
      return null;
    }
    const date = new Date(year, month - 1, day, hour, minute, second);
    if (date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    return date.getTime();
  }

  // Mar 01, 2024 10:00:00 AM（imessage-exporter）
  const english = text.match(
    /^([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i
  );
  if (english) {
    const month = MONTHS[english[1].slice(0, 3).toLowerCase()];
    if (month !== undefined) {
      let hour = Number(english[4]);
      const meridiem = (english[7] || '').toUpperCase();
      if (meridiem === 'PM' && hour < 12) hour += 12;
      if (meridiem === 'AM' && hour === 12) hour = 0;
      return new Date(
        Number(english[3]),
        month,
        Number(english[2]),
        hour,
        Number(english[5]),
        Number(english[6] || 0)
      ).getTime();
    }
  }

  // 2024-03-01T10:00:00 无时区，按本地时间处理
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const parsed = Date.parse(text);
    return Number.isNaN(parsed) ? null : parsed;
  }

  return null;
}

const TYPE_MARKERS: Array<[RegExp, ParsedMessage['type']]> = [
  [/\[图片\]|<image/i, 'image'],
  [/\[语音\]|<voice/i, 'voice'],
  [/\[视频\]|<video/i, 'video'],
  [/\[文件\]|<file/i, 'file'],
  [/\[位置\]|<location/i, 'location'],
  [/\[表情\]|<sticker/i, 'sticker'],
];

export function detectMessageType(content: string): ParsedMessage['type'] {
  for (const [pattern, type] of TYPE_MARKERS) {
    if (pattern.test(content)) return type;
  }
  return 'text';
}

/** 外部导出里的类型列/媒体字段 → 统一消息类型 */
export function mapMessageType(rawType: string | number | undefined | null): ParsedMessage['type'] {
  const value = String(rawType ?? '').trim().toLowerCase();
  if (!value) return 'text';
  if (['1', 'text', 'txt'].includes(value)) return 'text';
  if (['3', 'image', 'photo', 'picture'].includes(value)) return 'image';
  if (['34', 'voice', 'audio', 'voice_message'].includes(value)) return 'voice';
  if (['43', 'video', 'video_file', 'video_message'].includes(value)) return 'video';
  if (['47', 'sticker', 'animation', 'emoji'].includes(value)) return 'sticker';
  if (['48', 'location', 'geo'].includes(value)) return 'location';
  if (['49', 'file', 'document', 'link'].includes(value)) return 'file';
  return 'text';
}

export function clampScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(0, Math.min(1, score));
}
