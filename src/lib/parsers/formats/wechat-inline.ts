import type { ChatFormatParser, DraftMessage } from '../types';
import { isSystemMessage } from '../normalize';
import { detectMessageType, parseTimestamp } from './shared';

/** 2024-01-01 12:00(:00) 昵称: 内容（微信「逐条一行」导出、手抄记录） */
const HEADER =
  /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[ T]+((?:凌晨|早上|上午|中午|下午|晚上)?\s*\d{1,2}[：:]\d{2}(?:[：:]\d{2})?)\s+(.{1,40}?)\s*[:：]\s*(.*)$/;

export const wechatInlineParser: ChatFormatParser = {
  format: 'wechat-inline',

  sniff(sample: string): number {
    const lines = sample.split('\n').filter((line) => line.trim());
    if (lines.length === 0) return 0;
    let hits = 0;
    for (const line of lines) {
      if (HEADER.test(line)) hits += 1;
    }
    if (hits === 0) return 0;
    const ratio = hits / lines.length;
    return Math.min(0.95, ratio + (hits >= 2 ? 0.35 : 0.12));
  },

  parse(text: string) {
    const messages: DraftMessage[] = [];
    const warnings: string[] = [];
    let skipped = 0;
    let current: DraftMessage | null = null;

    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const match = line.match(HEADER);
      if (match) {
        const content = match[4].trim();
        current = {
          sender: match[3].trim(),
          content,
          at: parseTimestamp(`${match[1]} ${match[2]}`),
          type: detectMessageType(content),
          isSystem: isSystemMessage(content),
          raw: line,
        };
        messages.push(current);
      } else if (current) {
        current.content = current.content ? `${current.content}\n${line}` : line;
        current.isSystem = current.isSystem || isSystemMessage(line);
      } else {
        skipped += 1;
      }
    }

    if (skipped > 0) warnings.push(`有 ${skipped} 行无法识别已跳过`);
    return { messages, warnings };
  },
};
