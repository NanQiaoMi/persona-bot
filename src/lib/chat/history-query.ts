import { photoText } from '@/lib/chat/photo-text';
import { messagePreviewText } from '@/lib/chat/preview';
import type { ConversationMessage } from '@/lib/storage/types';

/** 对完整聊天记录（按先后排好序）的翻页、搜索与导出。纯函数，不碰存储 */

export interface HistoryPage {
  messages: ConversationMessage[];
  hasOlder: boolean;
  hasNewer: boolean;
}

export interface HistoryHit {
  id: string;
  speaker: string;
  timestamp: string;
  snippet: string;
  /** 消息里的第一张照片 */
  imageUrl?: string;
}

/** 按 id 找；页面刚发出的消息 id 与服务端不同，再按时间兜底 */
export function locateMessage(all: ConversationMessage[], id: string, timestamp?: string | null): number {
  const byId = all.findIndex((m) => m.id === id);
  if (byId !== -1 || !timestamp) return byId;
  return all.findIndex((m) => m.timestamp === timestamp);
}

function pageOf(all: ConversationMessage[], start: number, end: number): HistoryPage {
  const from = Math.max(0, start);
  const to = Math.min(all.length, end);
  return { messages: all.slice(from, to), hasOlder: from > 0, hasNewer: to < all.length };
}

export const pageBefore = (all: ConversationMessage[], index: number, limit: number): HistoryPage =>
  pageOf(all, index - limit, index);
export const pageAfter = (all: ConversationMessage[], index: number, limit: number): HistoryPage =>
  pageOf(all, index + 1, index + 1 + limit);
export const pageAround = (all: ConversationMessage[], index: number, radius: number): HistoryPage =>
  pageOf(all, index - radius, index + radius + 1);

export function searchTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
}

export function speakerName(m: ConversationMessage, title: string): string {
  if (m.role === 'user') return '我';
  return m.fromBot?.name || title;
}

/** 你发的照片，或 TA 拍来的照片（不含表情包） */
const photoOf = (m: ConversationMessage): string | undefined =>
  m.imageUrl || m.mediaCards?.find((c) => c.type === 'photo' && c.imageUrl)?.imageUrl;

/** 搜索和列表用的文字：照片算上那句描述 */
const textOf = (m: ConversationMessage): string => photoText({ ...m, content: messagePreviewText(m) });

function snippetOf(text: string, term: string | undefined): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = term ? flat.toLowerCase().indexOf(term) : 0;
  const start = Math.max(0, at - 24);
  const end = Math.min(flat.length, start + 90);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/** 列表里的一行：谁、什么时候、说了什么 */
export function historyHit(m: ConversationMessage, title: string, term?: string): HistoryHit {
  return {
    id: m.id,
    speaker: speakerName(m, title),
    timestamp: m.timestamp,
    snippet: snippetOf(textOf(m) || '[图片]', term),
    imageUrl: photoOf(m),
  };
}

/** 多个词用空格隔开，要全部出现；from / to 为毫秒时间戳，含头不含尾；photosOnly 只要照片。结果从新到旧 */
export function searchHistory(
  all: ConversationMessage[],
  opts: { query?: string; from?: number; to?: number; photosOnly?: boolean; title: string; limit?: number }
): { hits: HistoryHit[]; total: number } {
  const terms = searchTerms(opts.query || '');
  const hasRange = opts.from !== undefined || opts.to !== undefined;
  if (terms.length === 0 && !hasRange && !opts.photosOnly) return { hits: [], total: 0 };
  const limit = opts.limit ?? 50;
  const hits: HistoryHit[] = [];
  let total = 0;
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const m = all[i];
    if (opts.photosOnly && !photoOf(m)) continue;
    const text = textOf(m);
    if (!text && !m.imageUrl) continue;
    if (hasRange) {
      const at = Date.parse(m.timestamp);
      if (!(at >= (opts.from ?? -Infinity) && at < (opts.to ?? Infinity))) continue;
    }
    const lower = text.toLowerCase();
    if (!terms.every((t) => lower.includes(t))) continue;
    total += 1;
    if (hits.length < limit) {
      hits.push(historyHit(m, opts.title, terms[0]));
    }
  }
  return { hits, total };
}

/** 导出成便于阅读的 Markdown：按天分段。不含内心独白；图片只写说明，不内嵌 */
export function historyToMarkdown(all: ConversationMessage[], title: string, timeZone?: string): string {
  const day = new Intl.DateTimeFormat('zh-CN', { timeZone, dateStyle: 'full' });
  const time = new Intl.DateTimeFormat('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
  const lines = [`# 与${title}的聊天记录`, '', `共 ${all.length} 条`];
  let currentDay = '';
  for (const m of all) {
    const at = new Date(m.timestamp);
    const valid = !Number.isNaN(at.getTime());
    const label = valid ? day.format(at) : currentDay;
    if (label !== currentDay) {
      currentDay = label;
      lines.push('', `## ${label}`);
    }
    const parts = [m.quote && `> ${m.quote.name}：${m.quote.text}`, m.content?.trim()].filter(Boolean) as string[];
    if (m.imageUrl) parts.push(m.photoNote ? `[图片：${m.photoNote}]` : '[图片]');
    for (const c of m.mediaCards || []) {
      const kind = c.type === 'photo' ? '照片' : c.type === 'sticker' ? '表情包' : '语音';
      parts.push(`[${kind}${c.caption ? `：${c.caption}` : ''}]`);
    }
    if (parts.length === 0) continue;
    lines.push('', `**${speakerName(m, title)}** ${valid ? time.format(at) : ''}`.trimEnd(), '', parts.join('\n\n'));
  }
  return `${lines.join('\n')}\n`;
}
