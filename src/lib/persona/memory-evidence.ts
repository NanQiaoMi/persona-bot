/**
 * 新记忆要有出处：模型必须附上你的原话，程序在聊天里核对得上才写入。
 * 否则模型会把角色设定里自带的喜好（如「都喜欢海边木栈道」）当成你们聊过的事记下来。
 */
import { textContainment } from '@/lib/persona/learned';
import type { MemorySource } from '@/lib/persona/spec';

const QUOTE_MAX = 80;
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** 模型常把聊天记录里的说话人标签「用户:」一起抄下来 */
const withoutLabel = (quote: string) => quote.replace(/用户\s*(?:\[\d+\])?\s*[:：]/g, '');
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

/** 这段引文引到了哪几条消息 */
function messagesQuoted<T extends Said>(quote: string, userMessages: T[]): T[] {
  const parts = partsOf(quote);
  return userMessages.filter((m) => {
    const said = plain(m.content);
    return parts.some((part) => (part.length >= 4 && said.includes(part)) || part === said || (said.length >= 4 && part.includes(said)));
  });
}

/** 模型引用的原话出自哪条消息；连着引了几条时，取引到的最后一条 */
export function sourceOfQuote(quote: string, userMessages: Said[]): MemorySource {
  const found = messagesQuoted(quote, userMessages).at(-1);
  return {
    quote: withoutLabel(quote).replace(/\s+/g, ' ').trim().slice(0, QUOTE_MAX),
    ...(found?.id ? { messageId: found.id } : {}),
  };
}

/** 逐句检查时算要紧的几类；其余的由模型在 memories 里自己挑 */
export const VITAL_KINDS = ['健康', '忌口', '家人', '宠物', '感情', '工作学业', '住处', '日子', '称呼'] as const;
const VITAL = new RegExp(`^(?:${VITAL_KINDS.join('|')})\\s*[:：]\\s*(.+)$`);
const VITAL_TEXT_MAX = 60;
const KNOWN_CONTAINMENT = 0.6;
/** 到处都有的词，撞上了不能说明写的是同一件事 */
const COMMON_PAIRS = new Set(['用户', '喜欢', '一起', '觉得', '今天', '最近', '现在', '我们', '自己', '时候', '一个']);

const wordsOf = (text: string): string[] => {
  const pairs = [...text.matchAll(/(?=([\u4e00-\u9fff]{2}))/g)].map((m) => m[1]);
  return [...pairs.filter((p) => !COMMON_PAIRS.has(p)), ...(text.toLowerCase().match(/[a-z]{3,}|\d+/g) ?? [])];
};

/** 出处只能是原话：长消息取说到这件事的那一句，一句还太长就取最贴近的那一段 */
function excerptOf(content: string, relevance: (text: string) => number): string {
  const whole = content.replace(/\s+/g, ' ').trim();
  if (whole.length <= QUOTE_MAX) return whole;
  const best = (list: string[]) => list.reduce((a, b) => (relevance(b) > relevance(a) ? b : a)).trim();
  const sentence = best(whole.match(/[^。！!？?；;]+[。！!？?；;]*/g) ?? [whole]);
  if (sentence.length <= QUOTE_MAX) return sentence;
  const step = QUOTE_MAX / 4;
  const starts = Array.from({ length: Math.ceil((sentence.length - QUOTE_MAX) / step) }, (_, i) => i * step);
  return best([...starts, sentence.length - QUOTE_MAX].map((at) => sentence.slice(at, at + QUOTE_MAX)));
}

/** 本机规则摘出的这件事，就是刚补上的那件：同一条消息、说法对得上。同一条里的另一件事不算 */
export function isSupplied(fact: string, messageId: string | undefined, supplied: Array<{ text: string; source: MemorySource }>): boolean {
  const words = new Set(wordsOf(fact.replace(/^[^：]{2,6}：/, '')));
  return supplied.some(
    (s) => Boolean(messageId) && s.source.messageId === messageId && new Set(wordsOf(s.text).filter((w) => words.has(w))).size >= 2
  );
}

/**
 * 模型逐句检查时标了要紧、却没写进 memories 的，由程序补上：模型常常只挑一两件写，提醒它也没用。
 * lines 的键是第几句（从 1 起）。写的内容要和那句话对得上，对不上的不要；known 里已经记着的不重复补。
 */
export function missedVitalFacts<T extends Said>(
  lines: unknown,
  userMessages: T[],
  accepted: EvidencedMemory[],
  known: Array<{ text: string; source?: MemorySource }> = []
): Array<{ text: string; source: MemorySource }> {
  if (!lines || typeof lines !== 'object' || Array.isArray(lines)) return [];
  const covered = new Set(accepted.flatMap(({ quote }) => messagesQuoted(quote, userMessages)));
  return Object.entries(lines).flatMap(([n, value]) => {
    const message = userMessages[Number(n) - 1];
    const text = typeof value === 'string' ? value.trim().match(VITAL)?.[1].trim() : undefined;
    if (!message || !text || text.length < 4 || text.length > VITAL_TEXT_MAX || covered.has(message)) return [];
    const words = new Set(wordsOf(text));
    const shared = (other: string) => new Set(wordsOf(other).filter((w) => words.has(w))).size;
    if (shared(message.content) === 0) return [];
    if (
      known.some(
        (k) =>
          (message.id && k.source?.messageId === message.id && shared(k.text) > 0) || textContainment(k.text, text) >= KNOWN_CONTAINMENT
      )
    ) {
      return [];
    }
    return [{ text, source: { quote: excerptOf(message.content, shared), ...(message.id ? { messageId: message.id } : {}) } }];
  });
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
