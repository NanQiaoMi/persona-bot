/**
 * 新记忆要有出处：模型必须附上你的原话，程序在聊天里核对得上才写入。
 * 否则模型会把角色设定里自带的喜好（如「都喜欢海边木栈道」）当成你们聊过的事记下来。
 */
import type { MemorySource } from '@/lib/persona/spec';

const QUOTE_MAX = 80;
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** 模型常把聊天记录里的说话人标签「用户:」一起抄下来 */
const withoutLabel = (quote: string) => quote.replace(/用户\s*[:：]/g, '');
const partsOf = (quote: string) => withoutLabel(quote).split(/…+|\.{3,}|\n/).map(plain).filter(Boolean);

/** 引文确实出自你说过的话。允许连着引几句、换行或用省略号跳过中间；太短的只有整条消息就是它时才算 */
export function isUserQuote(quote: string, userMessages: string[]): boolean {
  const said = userMessages.map(plain);
  const all = said.join('');
  const parts = partsOf(quote);
  return parts.length > 0 && parts.every((part) => (part.length >= 4 ? all.includes(part) : said.includes(part)));
}

export interface EvidencedMemory {
  text: string;
  /** 用户的原话 */
  quote: string;
}

/** 从模型给的条目里挑出有出处的；没附原话或对不上的不要 */
export function memoriesWithEvidence(list: unknown, userMessages: string[]): EvidencedMemory[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const { text, quote } = (item ?? {}) as { text?: unknown; quote?: unknown };
    return typeof text === 'string' && typeof quote === 'string' && isUserQuote(quote, userMessages) ? [{ text, quote }] : [];
  });
}

type Said = { id?: string; content: string };

/** 模型引用的原话出自哪条消息；连着引了几条时，取引到的最后一条 */
export function sourceOfQuote(quote: string, userMessages: Said[]): MemorySource {
  const parts = partsOf(quote);
  const found = userMessages.findLast((m) => {
    const said = plain(m.content);
    return parts.some((part) => (part.length >= 4 && said.includes(part)) || part === said || (said.length >= 4 && part.includes(said)));
  });
  return {
    quote: withoutLabel(quote).replace(/\s+/g, ' ').trim().slice(0, QUOTE_MAX),
    ...(found?.id ? { messageId: found.id } : {}),
  };
}

/** 本机规则从这条消息里摘出来的：短消息留整句，长的只留摘出的那段 */
export function sourceOfFact(fact: string, message: Said): MemorySource {
  const said = message.content.replace(/\s+/g, ' ').trim();
  return {
    quote: said.length <= QUOTE_MAX ? said : fact.replace(/^[^：]{2,6}：/, '').slice(0, QUOTE_MAX),
    ...(message.id ? { messageId: message.id } : {}),
  };
}

/** 本机规则摘出的这件事，模型已经引用过同一句话记下了 */
export function isCovered(fact: string, accepted: EvidencedMemory[]): boolean {
  const core = plain(fact.replace(/^[^：]{2,6}：/, ''));
  return accepted.some(({ quote }) => {
    const q = plain(quote);
    return q.includes(core) || (q.length >= 4 && core.includes(q));
  });
}
