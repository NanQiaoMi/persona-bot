import type { ChatFormatParser, DraftMessage } from '../types';
import { isSystemMessage } from '../normalize';
import { detectMessageType, parseTimestamp } from './shared';

/**
 * QQ 导出：「2024-01-01 12:00:00 昵称(123456)」或「昵称<xx@qq.com>」抬头，下一行起为内容。
 * 也兼容抬头后面直接跟内容的单行写法（少见，但各家导出工具都略有差异）。
 */
const HEADER =
  /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[ T]+((?:凌晨|早上|上午|中午|下午|晚上)?\s*\d{1,2}[：:]\d{2}(?:[：:]\d{2})?)\s+(.+?)\s*(?:\((\d{4,12})\)|<([^>\s]+@[^>\s]+)>)\s*(?:[:：]\s*(.*))?$/;

function looksLikeQqHeader(line: string): RegExpMatchArray | null {
  return line.match(HEADER);
}

export const qqTxtParser: ChatFormatParser = {
  format: 'qq-txt',

  sniff(sample: string): number {
    const lines = sample.split('\n').filter((line) => line.trim());
    if (lines.length === 0) return 0;
    let hits = 0;
    for (const line of lines) {
      if (looksLikeQqHeader(line)) hits += 1;
    }
    if (hits === 0) return 0;
    return Math.min(0.98, hits / lines.length + 0.5);
  },

  parse(text: string) {
    const messages: DraftMessage[] = [];
    const warnings: string[] = [];
    let skipped = 0;
    let current: DraftMessage | null = null;

    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const match = looksLikeQqHeader(line);
      if (match) {
        const inlineContent = (match[6] || '').trim();
        current = {
          sender: match[3].trim(),
          content: inlineContent,
          at: parseTimestamp(`${match[1]} ${match[2]}`),
          type: detectMessageType(inlineContent),
          isSystem: isSystemMessage(inlineContent),
          raw: line,
        };
        messages.push(current);
        continue;
      }
      if (!current) {
        skipped += 1;
        continue;
      }
      current.content = current.content ? `${current.content}\n${line}` : line;
      current.type = detectMessageType(current.content);
      current.isSystem = current.isSystem || isSystemMessage(line);
    }

    const withContent = messages.filter((message) => message.content.trim().length > 0);
    if (messages.length !== withContent.length) {
      warnings.push(`有 ${messages.length - withContent.length} 条消息没有内容已跳过`);
    }
    if (skipped > 0) warnings.push(`有 ${skipped} 行无法识别已跳过`);
    return { messages: withContent, warnings };
  },
};
