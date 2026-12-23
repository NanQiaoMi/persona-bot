import type { ConversationMessage } from '@/lib/storage/types';

/**
 * 页面上的聊天 = 往上翻出来的旧消息 + 实时窗口（最近 100 条，随服务端同步）。
 * 旧消息只用来显示：发给模型的上下文、停止、重试都只看实时窗口。
 */
export interface OlderMessages {
  /** 属于哪个聊天（channelKey） */
  key: string;
  messages: ConversationMessage[];
  hasMore: boolean;
}

function isSame(a: ConversationMessage, b: ConversationMessage): boolean {
  return a.id === b.id || (a.role === b.role && a.timestamp === b.timestamp && a.content === b.content);
}

/**
 * 实时窗口向后滑动时，把滑出去的几条接到旧消息末尾，中间不留空档。
 * 新旧窗口完全接不上（离开太久）时返回 null：旧消息作废，往上翻时重新加载。
 */
export function slideOlder(
  older: OlderMessages | null,
  prevLive: ConversationMessage[],
  nextLive: ConversationMessage[]
): OlderMessages | null {
  if (!older || nextLive.length === 0) return older;
  // 重试会删掉旧回复，窗口可能往回退：退进来的那几条改由实时窗口显示
  const back = older.messages.findIndex((m) => isSame(m, nextLive[0]));
  if (back !== -1) return { ...older, messages: older.messages.slice(0, back) };
  const at = prevLive.findIndex((m) => isSame(m, nextLive[0]));
  if (at === -1) return null;
  // 同一次滑动可能被处理两遍（两次同步挨得很近），已经接上的不再接
  const known = new Set(older.messages.map((m) => m.id));
  const slid = prevLive.slice(0, at).filter((m) => !known.has(m.id));
  return slid.length === 0 ? older : { ...older, messages: [...older.messages, ...slid] };
}

export function withOlder(
  older: OlderMessages | null,
  key: string,
  live: ConversationMessage[]
): ConversationMessage[] {
  if (!older || older.key !== key || live.length === 0 || older.messages.length === 0) return live;
  const liveIds = new Set(live.map((m) => m.id));
  return [...older.messages.filter((m) => !liveIds.has(m.id)), ...live];
}
