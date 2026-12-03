import type { ChatFormatParser } from '../types';
import { wechatBlockParser } from './wechat-block';
import { wechatInlineParser } from './wechat-inline';
import { looseColonParser } from './loose-colon';

/**
 * 微信「导出为 HTML」：去标签后交给 block / inline 再试，纯 TS 不引入 DOM 库。
 */

const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

export function stripHtml(text: string): string {
  let output = text
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  for (const [entity, value] of Object.entries(ENTITIES)) {
    output = output.split(entity).join(value);
  }
  output = output.replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

export const htmlParser: ChatFormatParser = {
  format: 'html',

  sniff(sample: string): number {
    if (!/<\/?(html|body|div|p|span|table|section|article|br)\b/i.test(sample)) return 0;
    return 0.85;
  },

  parse(text: string) {
    const plain = stripHtml(text);
    const attempts = [wechatBlockParser, wechatInlineParser, looseColonParser];
    const warnings: string[] = [];
    for (const parser of attempts) {
      const result = parser.parse(plain);
      if (result.messages.length > 0) {
        warnings.push(...result.warnings);
        return { messages: result.messages, warnings };
      }
    }
    return { messages: [], warnings: ['HTML 里没有找到可识别的聊天消息'] };
  },
};
