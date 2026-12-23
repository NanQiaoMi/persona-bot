import { useCallback, useRef, useState } from "react";
import { channelKey } from "@/lib/chat/switch-sync";
import type { ChatChannel } from "./useChatChannel";

/** 实时窗口从服务端取最近 100 条；不足 100 条说明已经到头 */
const LIVE_WINDOW = 100;

export type OlderState = "none" | "idle" | "loading" | "error";

/** 往上滚时分批加载更早的消息，只用于显示 */
export function useOlderMessages(channel: ChatChannel) {
  const { activeSlug, activeGroupId, activeSlugRef, activeGroupIdRef, messages, displayMessages, olderMessages, setOlderMessages } =
    channel;
  const [status, setStatus] = useState<{ key: string; state: "loading" | "error" } | null>(null);
  const loadingKeyRef = useRef<string | null>(null);
  const key = channelKey({ slug: activeSlug, groupId: activeGroupId });
  const older = olderMessages?.key === key ? olderMessages : null;
  const hasMore = messages.length > 0 && (older ? older.hasMore : messages.length >= LIVE_WINDOW);

  const loadOlder = useCallback(async () => {
    const first = displayMessages[0];
    if (!hasMore || !first || loadingKeyRef.current === key) return;
    loadingKeyRef.current = key;
    setStatus({ key, state: "loading" });
    const stillHere = () =>
      channelKey({ slug: activeSlugRef.current, groupId: activeGroupIdRef.current }) === key;
    try {
      const params = new URLSearchParams({
        ...(activeGroupId ? { groupId: activeGroupId } : { slug: activeSlug }),
        before: first.id,
        at: first.timestamp || "",
      });
      const res = await fetch(`/api/history?${params}`, { cache: "no-store" });
      const data = await res.json();
      if (!data?.success || !Array.isArray(data.messages)) throw new Error("load failed");
      if (!stillHere()) return;
      setOlderMessages((prev) => {
        const rest = prev?.key === key ? prev.messages : [];
        // 加载期间旧消息被作废过（窗口接不上了）：这一页也接不上，丢掉
        if ((rest[0]?.id ?? first.id) !== first.id) return prev;
        return { key, messages: [...data.messages, ...rest], hasMore: Boolean(data.hasOlder) };
      });
      setStatus(null);
    } catch {
      if (stillHere()) setStatus({ key, state: "error" });
    } finally {
      if (loadingKeyRef.current === key) loadingKeyRef.current = null;
    }
  }, [activeGroupId, activeGroupIdRef, activeSlug, activeSlugRef, displayMessages, hasMore, key, setOlderMessages]);

  const olderState: OlderState = !hasMore ? "none" : status?.key === key ? status.state : "idle";
  return { olderState, loadOlder };
}

