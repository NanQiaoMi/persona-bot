import type { ChatFormatParser, DraftMessage } from '../types';
import { isSystemMessage } from '../normalize';
import { detectMessageType } from './shared';

/**
 * 兜底：「昵称: 内容」，没有时间。常见于从聊天窗口手动复制、或者 JSON 之外的纯文本。
 * 昵称限定 1~20 字且至少含一个字母/汉字，避免把「10:30 老地方」当成发送人。
 */
const LINE = /^([^:：\n]{1,20})[：:]\s*(.*)$/;

const NOISE_LINES = [
  /^以下是(新消息|更早的消息)/,
  /^消息记录/,
  /^聊天记录/,
  /^导出时间/,
  /^-+$/,
];

function looksLikeSender(raw: string): boolean {
  const sender = raw.trim();
  if (!sender) return false;
  if (/^\d+$/.test(sender)) return false;
  // JSON / 代码片段不是昵称
  if (/^[{\["']/.test(sender)) return false;
  if (/[\u4e00-\u9fffA-Za-z]/.test(sender) === false) return false;
  if (NOISE_LINES.some((pattern) => pattern.test(sender))) return false;
  return true;
}

export const looseColonParser: ChatFormatParser = {
  format: 'loose-colon',

  sniff(): number {
    return 0;
  },

  parse(text: string) {
    const messages: DraftMessage[] = [];
    const warnings: string[] = [];
    let current: DraftMessage | null = null;

    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      // URL 行里的「https://」不是「昵称: 内容」
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) continue;
      const match = line.match(LINE);
      if (match && looksLikeSender(match[1])) {
        const content = match[2].trim();
        current = {
          sender: match[1].trim(),
          content,
          at: null,
          type: detectMessageType(content),
          isSystem: isSystemMessage(content),
          raw: line,
        };
        messages.push(current);
        continue;
      }
      if (current) {
        current.content = current.content ? `${current.content}\n${line}` : line;
        current.type = detectMessageType(current.content);
        current.isSystem = current.isSystem || isSystemMessage(line);
      }
    }

    const filtered = messages.filter((message) => message.content.trim().length > 0);
    if (filtered.length > 0) warnings.push('未找到时间，消息按导入顺序排列');
    return { messages: filtered, warnings };
  },
};
