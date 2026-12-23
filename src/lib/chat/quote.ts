import { messagePreviewText } from '@/lib/chat/preview';
import type { ConversationMessage, MessageQuote } from '@/lib/storage/types';

/** 引用里保留的原文长度：够模型认出是哪一句，又不会把长文整段重复一遍 */
export const QUOTE_TEXT_LIMIT = 120;
/** 引用你自己的话时显示的名字 */
export const SELF_QUOTE_NAME = '我';

/** 把一条消息做成引用；没有文字也没有图片的消息引用不了 */
export function quoteOf(msg: ConversationMessage, speaker: string): MessageQuote | null {
  const text = messagePreviewText(msg).replace(/\s+/g, ' ').trim() || (msg.imageUrl ? '[图片]' : '');
  if (!text) return null;
  return {
    id: msg.id,
    name: speaker,
    text: text.length > QUOTE_TEXT_LIMIT ? `${text.slice(0, QUOTE_TEXT_LIMIT)}…` : text,
  };
}

/** 校验请求里带来的引用；格式不对就当没有引用，不影响发消息 */
export function parseQuote(raw: unknown): MessageQuote | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { id, name, text } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof text !== 'string') return undefined;
  if (!id || !text.trim()) return undefined;
  return { id: id.slice(0, 128), name: name.slice(0, 60), text: text.trim().slice(0, QUOTE_TEXT_LIMIT + 1) };
}

/** 给模型看的正文：先说明在回应哪一句。只在发给模型时拼上，存下来的消息内容不变 */
export function withQuoteContext(msg: { content: string; quote?: MessageQuote }): string {
  if (!msg.quote) return msg.content;
  const whose = msg.quote.name === SELF_QUOTE_NAME ? '自己' : `「${msg.quote.name}」`;
  return `（引用${whose}之前说的「${msg.quote.text}」来回复）\n${msg.content}`;
}
