import type {
  ChatFormat,
  ChatFormatParser,
  ParseChatLogOptions,
  ParseChatLogResult,
  ParsedChatMessage,
} from './types';
import { normalizeChatText } from './normalize';
import { detectFormat } from './detect';
import { summarizeParticipants } from './summarize';
import { wechatInlineParser } from './formats/wechat-inline';
import { wechatBlockParser } from './formats/wechat-block';
import { wechatCsvParser } from './formats/wechat-csv';
import { qqTxtParser } from './formats/qq-txt';
import { imessageTxtParser } from './formats/imessage-txt';
import { telegramJsonParser } from './formats/telegram-json';
import { genericJsonParser } from './formats/generic-json';
import { htmlParser } from './formats/html';
import { looseColonParser } from './formats/loose-colon';

const PARSERS: Partial<Record<ChatFormat, ChatFormatParser>> = {
  'wechat-inline': wechatInlineParser,
  'wechat-block': wechatBlockParser,
  'wechat-csv': wechatCsvParser,
  'qq-txt': qqTxtParser,
  'imessage-txt': imessageTxtParser,
  'telegram-json': telegramJsonParser,
  'generic-json': genericJsonParser,
  html: htmlParser,
  'loose-colon': looseColonParser,
};

function emptyResult(warnings: string[]): ParseChatLogResult {
  return {
    format: 'unknown',
    confidence: 0,
    messages: [],
    participants: [],
    dateRange: { start: null, end: null },
    warnings,
  };
}

/**
 * 统一入口：识别格式 → 解析 → 补齐时间（没有时间的消息继承上一条，绝不用 new Date()）
 * → 按时间升序 → 统计参与者。
 */
export function parseChatLog(text: string, options: ParseChatLogOptions = {}): ParseChatLogResult {
  const normalized = normalizeChatText(text);
  if (!normalized.trim()) {
    return emptyResult(['内容为空，没有可解析的聊天记录']);
  }

  const forced = options.forceFormat && options.forceFormat !== 'unknown' ? options.forceFormat : null;
  const detection = forced
    ? { format: forced, confidence: 1, reason: '手动指定格式' }
    : detectFormat(normalized, options.filename);

  const parser = PARSERS[detection.format];
  if (!parser) return emptyResult([detection.reason]);

  let parsed = parser.parse(normalized);
  let format = detection.format;
  let confidence = detection.confidence;
  const fallbackWarnings: string[] = [];

  // 嗅探命中了但一条都没解析出来（比如只凭 .csv 后缀弱命中）时，退回纯文本兜底
  if (parsed.messages.length === 0 && !forced && format !== 'loose-colon') {
    const loose = looseColonParser.parse(normalized);
    if (loose.messages.length > 0) {
      parsed = loose;
      format = 'loose-colon';
      confidence = 0.3;
      fallbackWarnings.push('识别到的格式没解析出消息，已按「昵称: 内容」纯文本兜底');
    }
  }

  if (parsed.messages.length === 0) {
    return {
      ...emptyResult([...parsed.warnings, ...fallbackWarnings, detection.reason]),
      format,
      confidence,
    };
  }

  let lastKnownAt: number | null = null;
  const messages: ParsedChatMessage[] = parsed.messages.map((draft, index) => {
    const hasTimestamp = draft.at !== null;
    if (draft.at !== null) lastKnownAt = draft.at;
    const at = draft.at ?? lastKnownAt ?? 0;
    return {
      id: `msg_${index}`,
      sender: draft.sender,
      content: draft.content,
      timestamp: new Date(at),
      type: draft.type,
      isFromTarget: false,
      isSystem: draft.isSystem,
      hasTimestamp,
      raw: draft.raw,
      metadata: draft.metadata,
    };
  });

  // 稳定排序：没有时间的消息保持导入顺序（时间都继承为同一个值时顺序不变）
  messages.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

  const timed = messages.filter((message) => message.hasTimestamp);
  let minAt = Number.POSITIVE_INFINITY;
  let maxAt = Number.NEGATIVE_INFINITY;
  for (const message of timed) {
    const at = message.timestamp.getTime();
    if (at < minAt) minAt = at;
    if (at > maxAt) maxAt = at;
  }
  const dateRange =
    timed.length === 0
      ? { start: null, end: null }
      : {
          start: new Date(minAt).toISOString(),
          end: new Date(maxAt).toISOString(),
        };

  const warnings = Array.from(new Set([...parsed.warnings, ...fallbackWarnings]));
  if (timed.length === 0 && !warnings.some((warning) => warning.includes('未找到时间'))) {
    warnings.push('未找到时间，消息按导入顺序排列');
  }

  return {
    format,
    confidence,
    messages,
    participants: summarizeParticipants(messages),
    dateRange,
    warnings,
  };
}

export type {
  ChatFormat,
  ChatFormatParser,
  DraftMessage,
  FormatDetection,
  FormatParseResult,
  ParseChatLogOptions,
  ParseChatLogResult,
  ParsedChatMessage,
  ParticipantSummary,
} from './types';
export { detectFormat } from './detect';
export { summarizeParticipants } from './summarize';
export { normalizeChatText, decodeChatLogBytes, isSystemMessage } from './normalize';
