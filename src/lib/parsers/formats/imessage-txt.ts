import type { ChatFormatParser, DraftMessage } from '../types';
import { isSystemMessage } from '../normalize';
import { detectMessageType, parseTimestamp } from './shared';

/**
 * imessage-exporter 的 TXT：日期一行、发送人一行、内容若干行，空行分隔。
 * 例：
 * Mar 01, 2024  10:00:00 AM
 * 阿紫
 * 今天去看展吗？
 */
const DATE_LINE =
  /^([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i;

export const imessageTxtParser: ChatFormatParser = {
  format: 'imessage-txt',

  sniff(sample: string, filename?: string): number {
    const lines = sample.split('\n');
    let dateLines = 0;
    for (const line of lines) {
      if (DATE_LINE.test(line.trim())) dateLines += 1;
    }
    if (dateLines === 0) return 0;
    if (filename?.toLowerCase().endsWith('.json')) return 0;
    return Math.min(0.95, 0.55 + dateLines * 0.1);
  },

  parse(text: string) {
    const messages: DraftMessage[] = [];
    const warnings: string[] = [];
    const lines = text.split('\n');

    let at: number | null = null;
    let stage: 'idle' | 'expect-sender' | 'content' = 'idle';
    let sender = '';
    let contentLines: string[] = [];
    let skipped = 0;

    const flush = () => {
      const content = contentLines.join('\n').trim();
      if (sender && content) {
        messages.push({
          sender,
          content,
          at,
          type: detectMessageType(content),
          isSystem: isSystemMessage(content),
        });
      } else if (sender && !content) {
        skipped += 1;
      }
      sender = '';
      contentLines = [];
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (DATE_LINE.test(line)) {
        flush();
        at = parseTimestamp(line);
        stage = 'expect-sender';
        continue;
      }
      if (stage === 'expect-sender') {
        if (!line) continue;
        sender = line;
        stage = 'content';
        continue;
      }
      if (stage === 'content') {
        if (!line) {
          flush();
          stage = 'idle';
          continue;
        }
        contentLines.push(line);
      }
    }
    flush();

    if (messages.length === 0) warnings.push('没有找到「日期 / 发送人 / 内容」三段式消息');
    if (skipped > 0) warnings.push(`有 ${skipped} 条消息没有内容已跳过`);
    return { messages, warnings };
  },
};
