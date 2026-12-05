import type { ChatFormatParser, DraftMessage } from '../types';
import { isSystemMessage } from '../normalize';
import { detectMessageType, parseTimestamp } from './shared';

/**
 * Telegram Desktop 导出的 result.json：messages[].from / date（秒级时间戳）/ text。
 * text 可能是字符串，也可能是 [{type:'link', text:'...'}] 片段数组，需要拼起来。
 */

interface TelegramRawMessage {
  type?: string;
  from?: string;
  actor?: string;
  from_id?: string;
  date?: number | string;
  date_unixtime?: string;
  text?: unknown;
  media_type?: string;
  photo?: string;
  voice_message?: string;
  video_file?: string;
  sticker_emoji?: string;
  file?: string;
  location_information?: unknown;
}

function extractText(text: unknown): string {
  if (typeof text === 'string') return text;
  if (Array.isArray(text)) {
    return text
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('');
  }
  if (text && typeof text === 'object' && 'text' in text) {
    return String((text as { text?: unknown }).text ?? '');
  }
  return '';
}

function messageType(message: TelegramRawMessage, content: string) {
  if (message.photo) return 'image' as const;
  if (message.voice_message) return 'voice' as const;
  if (message.video_file) return 'video' as const;
  if (message.sticker_emoji) return 'sticker' as const;
  if (message.file) return 'file' as const;
  if (message.location_information) return 'location' as const;
  return detectMessageType(content);
}

function parseTelegramDate(message: TelegramRawMessage): number | null {
  if (typeof message.date === 'number') {
    return message.date > 1e12 ? message.date : message.date * 1000;
  }
  if (typeof message.date === 'string') return parseTimestamp(message.date);
  if (typeof message.date_unixtime === 'string') return parseTimestamp(message.date_unixtime);
  return null;
}

export function readTelegramMessages(text: string): TelegramRawMessage[] | null {
  try {
    const data = JSON.parse(text) as { messages?: unknown };
    if (!data || !Array.isArray(data.messages)) return null;
    return data.messages.filter(
      (item): item is TelegramRawMessage => Boolean(item) && typeof item === 'object'
    );
  } catch {
    return null;
  }
}

export const telegramJsonParser: ChatFormatParser = {
  format: 'telegram-json',

  sniff(sample: string): number {
    const messages = readTelegramMessages(sample);
    if (!messages || messages.length === 0) return 0;
    const withFrom = messages.filter((message) => typeof message.from === 'string').length;
    const withDate = messages.filter(
      (message) => typeof message.date === 'number' || typeof message.date === 'string'
    ).length;
    if (withFrom === 0) return 0;
    return Math.min(0.98, 0.6 + (withFrom / messages.length) * 0.2 + (withDate > 0 ? 0.2 : 0));
  },

  parse(text: string) {
    const raw = readTelegramMessages(text);
    if (!raw) return { messages: [], warnings: ['不是 Telegram result.json（缺少 messages 数组）'] };

    const messages: DraftMessage[] = [];
    const warnings: string[] = [];
    let serviceCount = 0;

    for (const message of raw) {
      const content = extractText(message.text).trim();
      const sender = (message.from || message.actor || '').trim();
      const isService = message.type === 'service' || !sender;
      if (isService) {
        serviceCount += 1;
        if (!content) continue;
      }
      if (!content) continue;
      messages.push({
        sender: sender || '系统',
        content,
        at: parseTelegramDate(message),
        type: messageType(message, content),
        isSystem: isService || isSystemMessage(content),
      });
    }

    if (serviceCount > 0) warnings.push(`已跳过 ${serviceCount} 条 Telegram 服务消息`);
    return { messages, warnings };
  },
};
