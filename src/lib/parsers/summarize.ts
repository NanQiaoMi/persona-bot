import type { ParsedChatMessage, ParticipantSummary } from './types';

/** 按发言数统计参与者，系统消息排除；samples 用短文本，方便用户确认「TA 是谁」 */
export function summarizeParticipants(messages: ParsedChatMessage[]): ParticipantSummary[] {
  const summaries = new Map<
    string,
    {
      count: number;
      textCount: number;
      firstAt: number | null;
      lastAt: number | null;
      samples: string[];
    }
  >();

  for (const message of messages) {
    if (message.isSystem) continue;
    const name = message.sender.trim();
    if (!name) continue;

    const entry =
      summaries.get(name) ||
      { count: 0, textCount: 0, firstAt: null, lastAt: null, samples: [] };
    entry.count += 1;
    if (message.type === 'text') {
      entry.textCount += 1;
      const content = message.content.trim();
      if (content.length >= 3 && content.length <= 60 && !entry.samples.includes(content)) {
        if (entry.samples.length < 3) entry.samples.push(content);
      }
    }
    if (message.hasTimestamp) {
      const time = message.timestamp.getTime();
      if (entry.firstAt === null || time < entry.firstAt) entry.firstAt = time;
      if (entry.lastAt === null || time > entry.lastAt) entry.lastAt = time;
    }
    summaries.set(name, entry);
  }

  return Array.from(summaries.entries())
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([name, entry]) => ({
      name,
      count: entry.count,
      textCount: entry.textCount,
      firstAt: entry.firstAt === null ? null : new Date(entry.firstAt).toISOString(),
      lastAt: entry.lastAt === null ? null : new Date(entry.lastAt).toISOString(),
      samples: entry.samples,
    }));
}

