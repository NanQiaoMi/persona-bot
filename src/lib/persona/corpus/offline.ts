import type { ParsedChatMessage } from '@/lib/parsers';

/**
 * 离线兜底用的客观统计：只从记录里数出来，不推测、不编造。
 */

function dayOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 消息最多的几天（按日期先后排列），每天附一句 TA 当天说过的、长度适中的原话 */
export function findBusiestDays(
  messages: ParsedChatMessage[],
  isTarget: (sender: string) => boolean,
  max = 5
): Array<{ day: string; count: number; quote?: string }> {
  const days = new Map<string, { count: number; quote?: string }>();
  for (const message of messages) {
    if (message.isSystem || !message.hasTimestamp || !message.content.trim()) continue;
    const day = dayOf(message.timestamp);
    const entry = days.get(day) || { count: 0 };
    entry.count += 1;
    const text = message.content.trim();
    const length = Array.from(text).length;
    if (!entry.quote && message.type === 'text' && isTarget(message.sender) && length >= 4 && length <= 30) {
      entry.quote = text;
    }
    days.set(day, entry);
  }
  return Array.from(days.entries())
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, max)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, entry]) => ({ day, count: entry.count, ...(entry.quote ? { quote: entry.quote } : {}) }));
}
