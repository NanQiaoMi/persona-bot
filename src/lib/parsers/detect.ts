import type { ChatFormatParser, FormatDetection } from './types';
import { firstLines, normalizeChatText } from './normalize';
import { wechatInlineParser } from './formats/wechat-inline';
import { wechatBlockParser } from './formats/wechat-block';
import { wechatCsvParser } from './formats/wechat-csv';
import { qqTxtParser } from './formats/qq-txt';
import { imessageTxtParser } from './formats/imessage-txt';
import { telegramJsonParser } from './formats/telegram-json';
import { genericJsonParser } from './formats/generic-json';
import { htmlParser } from './formats/html';
import { looseColonParser } from './formats/loose-colon';

/** 行式格式按前 200 行嗅探；JSON 需要完整内容才能 JSON.parse */
const LINE_PARSERS: ChatFormatParser[] = [
  wechatCsvParser,
  qqTxtParser,
  imessageTxtParser,
  wechatInlineParser,
  wechatBlockParser,
  htmlParser,
];

const JSON_PARSERS: ChatFormatParser[] = [telegramJsonParser, genericJsonParser];

const FORMAT_NAMES: Record<string, string> = {
  'wechat-inline': '微信（逐条一行）',
  'wechat-block': '微信 TXT（抬头 + 内容）',
  'wechat-csv': '微信 CSV',
  'qq-txt': 'QQ 导出',
  'imessage-txt': 'iMessage 导出',
  'telegram-json': 'Telegram result.json',
  'generic-json': '通用 JSON',
  html: 'HTML',
  'loose-colon': '纯文本（昵称: 内容）',
};

/** JSON 完整解析嗅探的字符上限（高于 20MB 上传上限，避免合法大 JSON 被截断破坏语法） */
const MAX_JSON_SNIFF_CHARS = 25 * 1024 * 1024;

function sniffOversizedJson(prefix: string): { format: 'telegram-json' | 'generic-json'; score: number } | null {
  if (/"messages"\s*:\s*\[/.test(prefix) && /"from"\s*:/.test(prefix) && /"date(?:_unixtime)?"\s*:/.test(prefix)) {
    return { format: 'telegram-json', score: 0.75 };
  }
  if (
    /"(?:sender|from|name|nickname|talker|author|user)"\s*:/.test(prefix) &&
    /"(?:content|text|message|msg|body)"\s*:/.test(prefix)
  ) {
    return { format: 'generic-json', score: 0.65 };
  }
  return null;
}

export function detectFormat(text: string, filename?: string): FormatDetection {
  const normalized = normalizeChatText(text);
  const trimmed = normalized.trim();
  const sample = firstLines(normalized, 200);
  const startsLikeJson = /^[\[{]/.test(trimmed);

  const jsonCandidates = startsLikeJson
    ? normalized.length <= MAX_JSON_SNIFF_CHARS
      ? JSON_PARSERS.map((parser) => ({
          parser,
          score: parser.sniff(normalized, filename),
        }))
      : (() => {
          const heuristic = sniffOversizedJson(trimmed.slice(0, 65536));
          return JSON_PARSERS.map((parser) => ({
            parser,
            score: heuristic && heuristic.format === parser.format ? heuristic.score : 0,
          }));
        })()
    : JSON_PARSERS.map((parser) => ({ parser, score: 0 }));

  const candidates = [
    ...LINE_PARSERS.map((parser) => ({
      parser,
      score: parser.sniff(sample, filename),
    })),
    ...jsonCandidates,
  ];

  let best = candidates[0];
  for (const candidate of candidates.slice(1)) {
    if (candidate.score > best.score) best = candidate;
  }

  if (best.score >= 0.3) {
    return {
      format: best.parser.format,
      confidence: Math.min(1, Math.round(best.score * 100) / 100),
      reason: `匹配到「${FORMAT_NAMES[best.parser.format] || best.parser.format}」格式`,
    };
  }

  // JSON 文件坏了或不是聊天记录时，不要退回纯文本把 {"messages" 当成发送人
  const looksLikeJson =
    /^\{/.test(trimmed) ||
    /^\[\s*[{"\d-]/.test(trimmed) ||
    Boolean(filename?.toLowerCase().endsWith('.json') && /^[\[{]/.test(trimmed));
  if (looksLikeJson) {
    return {
      format: 'unknown',
      confidence: 0,
      reason: 'JSON 解析失败或不是聊天记录，请确认文件完整',
    };
  }

  const loose = looseColonParser.parse(normalized);
  if (loose.messages.length > 0) {
    return {
      format: 'loose-colon',
      confidence: 0.3,
      reason: '没有时间戳，按「昵称: 内容」纯文本解析',
    };
  }

  return {
    format: 'unknown',
    confidence: 0,
    reason: '未识别格式，请确认是微信 / QQ / iMessage / Telegram 的导出文件',
  };
}
