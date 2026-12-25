import type { ConversationMessage, PersonaMode } from '@/lib/storage/types';

export interface PendingBurstSnapshot {
  slug: string;
  groupId: string | null;
  mode: PersonaMode;
  thinkMode: boolean;
  deepSearch: boolean;
  messages: ConversationMessage[];
}

/** 发给 /api/chat/stream 的单条消息：只带服务端需要的字段。照片只传地址，整张嵌入的旧图不重传，免得超过大小上限 */
export function toRequestMessage(m: ConversationMessage) {
  return { role: m.role, content: m.content, imageUrl: m.imageUrl?.startsWith('data:') ? undefined : m.imageUrl, timestamp: m.timestamp, quote: m.quote };
}

export function buildStreamRequestBody(snapshot: PendingBurstSnapshot) {
  return {
    slug: snapshot.slug,
    groupId: snapshot.groupId || undefined,
    messages: snapshot.messages.map(toRequestMessage),
    mode: snapshot.mode,
    thinkMode: snapshot.thinkMode,
    deepSearch: snapshot.deepSearch,
  };
}

export function channelKey(target: { slug?: string | null; groupId?: string | null }): string {
  if (target.groupId) return `group:${target.groupId}`;
  return `chat:${target.slug || ''}`;
}

function isSameUserMessage(a: ConversationMessage, b: ConversationMessage): boolean {
  return (
    a.id === b.id ||
    (a.role === 'user' &&
      b.role === 'user' &&
      a.content === b.content &&
      (!a.timestamp || !b.timestamp || a.timestamp === b.timestamp))
  );
}

/**
 * 过滤掉已落盘到服务端的本地待确认消息，并丢弃超时条目，避免异常残留。
 */
export function pruneSavedPendingMessages(
  pending: ConversationMessage[],
  serverMessages: ConversationMessage[],
  nowMs = Date.now(),
  maxAgeMs = 120_000
): ConversationMessage[] {
  if (pending.length === 0) return [];
  const recentServer = serverMessages.slice(-40);
  return pending.filter((msg) => {
    const ts = msg.timestamp ? Date.parse(msg.timestamp) : NaN;
    if (Number.isFinite(ts) && nowMs - ts > maxAgeMs) return false;
    return !recentServer.some((s) => isSameUserMessage(msg, s));
  });
}

/**
 * 把服务端权威消息与本地尚未落盘的用户消息合并，避免切回或历史加载晚到时覆盖刚发出的消息。
 */
export function mergeServerWithLocalPending(
  prev: ConversationMessage[],
  serverMessages: ConversationMessage[],
  pendingLocal: ConversationMessage[]
): ConversationMessage[] {
  const unsaved = pruneSavedPendingMessages(pendingLocal, serverMessages);
  const next = unsaved.length > 0 ? [...serverMessages, ...unsaved] : serverMessages;
  if (
    prev.length === next.length &&
    prev.every((m, idx) => JSON.stringify(m) === JSON.stringify(next[idx]))
  ) {
    return prev;
  }
  return next;
}

/**
 * 把后台拉取到的服务端消息合并到当前列表：
 * - 以服务端消息为权威基准（更新既有消息的 mediaCards 状态，并合入后台新落盘的回复）；
 * - 保留尚未落盘到服务端、刚在本地发出的末尾用户消息（避免闪烁消失）；
 * - 若合并结果与 prev 完全一致，返回 prev 引用以避免多余重渲染。
 */
export function mergePolledMessages(
  prev: ConversationMessage[],
  serverMessages: ConversationMessage[]
): ConversationMessage[] {
  if (serverMessages.length === 0) return prev;

  const recentServer = serverMessages.slice(-40);
  const unsavedTailUsers: ConversationMessage[] = [];
  for (let i = prev.length - 1; i >= 0; i -= 1) {
    const m = prev[i];
    if (m.role !== 'user') break;
    if (!recentServer.some((s) => isSameUserMessage(m, s))) {
      unsavedTailUsers.unshift(m);
    } else {
      break;
    }
  }

  const next = unsavedTailUsers.length > 0 ? [...serverMessages, ...unsavedTailUsers] : serverMessages;
  if (
    prev.length === next.length &&
    prev.every((m, idx) => JSON.stringify(m) === JSON.stringify(next[idx]))
  ) {
    return prev;
  }
  return next;
}

/** 这个单聊 / 群聊在服务端的最新消息；读不到时返回 null */
export async function fetchChannelMessages(target: {
  slug?: string | null;
  groupId?: string | null;
}): Promise<ConversationMessage[] | null> {
  try {
    const res = await fetch(
      target.groupId
        ? `/api/groups/${encodeURIComponent(target.groupId)}`
        : `/api/conversations?slug=${encodeURIComponent(target.slug || '')}&limit=100`,
      { cache: 'no-store' }
    );
    const data = await res.json();
    return data?.success && Array.isArray(data.messages) ? data.messages : null;
  } catch {
    return null;
  }
}

/** 等上一轮写完再发时，把刚写完的回复补进上下文，免得 TA 把上一句又答一遍 */
export function historyAfterWaiting(
  original: ConversationMessage[],
  server: ConversationMessage[] | null
): ConversationMessage[] {
  if (!server) return original;
  const merged = mergePolledMessages(original, server);
  return merged[merged.length - 1]?.role === 'user' ? merged : original;
}

function abortableWait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 发起一轮对话。上一轮还在后台写（409）时排队等它写完再发，不丢你刚说的话。
 * makeBody 每次尝试都会调用，attempt > 0 表示已经等过，可以换上最新的上下文。
 */
export async function postChatStream(
  makeBody: (attempt: number) => unknown | Promise<unknown>,
  options: { signal?: AbortSignal; retryMs?: number; maxWaitMs?: number } = {}
): Promise<Response> {
  const { signal, retryMs = 1500, maxWaitMs = 120_000 } = options;
  const startedAt = Date.now();
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(await makeBody(attempt)),
    });
    if (res.status !== 409 || Date.now() - startedAt >= maxWaitMs) return res;
    void res.body?.cancel().catch(() => {});
    await abortableWait(retryMs, signal);
  }
}

/** 通知服务端真正停止这一轮（只断开连接的话，服务端会在后台写完） */
export async function requestStopTurn(target: {
  slug?: string | null;
  groupId?: string | null;
}): Promise<boolean> {
  try {
    const res = await fetch('/api/chat/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: target.slug || undefined,
        groupId: target.groupId || undefined,
      }),
    });
    const data = await res.json();
    return Boolean(data?.stopped);
  } catch {
    return false;
  }
}
