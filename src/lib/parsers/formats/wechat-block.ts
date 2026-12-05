import type { ChatFormatParser, DraftMessage } from '../types';
import { isSystemMessage } from '../normalize';
import { detectMessageType, parseTimestamp } from './shared';

/** 抬头一行「2024-01-01 12:00:00 昵称」，下一行起为内容（WeChatMsg / 留痕 TXT） */
const TIME_FIRST =
  /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[ T]+((?:凌晨|早上|上午|中午|下午|晚上)?\s*\d{1,2}[：:]\d{2}(?:[：:]\d{2})?)\s+(.{1,40})$/;
/** 少数工具写成「昵称 2024-01-01 12:00:00」 */
const NAME_FIRST =
  /^(.{1,40}?)\s+(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[ T]+((?:凌晨|早上|上午|中午|下午|晚上)?\s*\d{1,2}[：:]\d{2}(?:[：:]\d{2})?)$/;

interface BlockHeader {
  sender: string;
  at: number | null;
  /** 抬头带秒（WeChatMsg 的典型写法），用来区分「内容恰好以日期时间开头」 */
  hasSeconds: boolean;
}

export function matchWechatBlockHeader(line: string): BlockHeader | null {
  const timeFirst = line.match(TIME_FIRST);
  if (timeFirst) {
    const sender = timeFirst[3].trim();
    // 带冒号的其实是「时间 昵称: 内容」的单行格式，交给 wechat-inline
    if (!sender || /[:：]/.test(sender)) return null;
    return {
      sender,
      at: parseTimestamp(`${timeFirst[1]} ${timeFirst[2]}`),
      hasSeconds: (timeFirst[2].match(/[:：]/g) || []).length >= 2,
    };
  }
  const nameFirst = line.match(NAME_FIRST);
  if (nameFirst) {
    const sender = nameFirst[1].trim();
    if (!sender || /[:：]/.test(sender)) return null;
    return {
      sender,
      at: parseTimestamp(`${nameFirst[2]} ${nameFirst[3]}`),
      hasSeconds: (nameFirst[3].match(/[:：]/g) || []).length >= 2,
    };
  }
  return null;
}

export const wechatBlockParser: ChatFormatParser = {
  format: 'wechat-block',

  sniff(sample: string): number {
    const lines = sample.split('\n');
    const nonEmpty = lines.filter((line) => line.trim());
    if (nonEmpty.length === 0) return 0;
    let headers = 0;
    let headersWithContent = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const header = matchWechatBlockHeader(lines[i].trim());
      if (!header) continue;
      headers += 1;
      for (let j = i + 1; j < lines.length; j += 1) {
        const next = lines[j].trim();
        if (!next) continue;
        if (!matchWechatBlockHeader(next)) headersWithContent += 1;
        break;
      }
    }
    if (headers === 0) return 0;
    const ratio = headers / nonEmpty.length;
    return Math.min(0.9, ratio + (headersWithContent > 0 ? 0.3 : 0.05));
  },

  parse(text: string) {
    const messages: DraftMessage[] = [];
    const warnings: string[] = [];
    let skipped = 0;
    let current: DraftMessage | null = null;
    /** 当前这条消息的抬头是否第一次引入了这个发送人（并回正文时要撤销） */
    let currentIntroducedSender = false;
    const knownSenders = new Set<string>();

    // 「看着像抬头、后面却没有内容」且「发送人」从没出现过的行，其实是上一条消息的正文
    // （如「2024-01-02 09:00 老地方见」）：不管时间早晚，都并回上一条，而不是当作空消息丢掉。
    // 熟面孔的空消息（如只导出了抬头的图片）仍按原样跳过，避免把真抬头拼进别人的话里。
    const foldEmptyIntoPrevious = () => {
      if (!current || current.content.trim() || messages.length < 2 || !currentIntroducedSender) return;
      const previous = messages[messages.length - 2];
      messages.pop();
      knownSenders.delete(current.sender);
      previous.content = previous.content ? `${previous.content}\n${current.raw}` : current.raw || '';
      previous.type = detectMessageType(previous.content);
      current = previous;
      currentIntroducedSender = false;
    };

    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const header = matchWechatBlockHeader(line);
      if (header) {
        // 内容行也可能以「日期 时间」开头（如「2024-01-02 09:00 老地方见」）：
        // 只有在没有上一条、上一条还没内容、发送人是熟面孔、或者抬头带秒时才认作新消息。
        const timeLooksNew =
          !current || current.at === null || header.at === null || header.at >= current.at;
        const canStartNew =
          !current ||
          !current.content.trim() ||
          (timeLooksNew && (knownSenders.has(header.sender) || header.hasSeconds));
        if (canStartNew) {
          foldEmptyIntoPrevious();
          currentIntroducedSender = !knownSenders.has(header.sender);
          knownSenders.add(header.sender);
          current = {
            sender: header.sender,
            content: '',
            at: header.at,
            type: 'text',
            isSystem: false,
            raw: line,
          };
          messages.push(current);
          continue;
        }
      }
      if (!current) {
        skipped += 1;
        continue;
      }
      current.content = current.content ? `${current.content}\n${line}` : line;
      current.type = detectMessageType(current.content);
      current.isSystem = current.isSystem || isSystemMessage(line);
    }

    foldEmptyIntoPrevious();
    const withContent = messages.filter((message) => message.content.trim().length > 0);
    const emptyCount = messages.length - withContent.length;
    if (emptyCount > 0) warnings.push(`有 ${emptyCount} 条消息没有内容已跳过`);
    if (skipped > 0) warnings.push(`有 ${skipped} 行无法识别已跳过`);
    return { messages: withContent, warnings };
  },
};
