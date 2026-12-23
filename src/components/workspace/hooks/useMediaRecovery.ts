import { useCallback, useEffect } from "react";
import { hasPendingMedia } from "@/lib/media/media-state";
import { channelKey } from "@/lib/chat/switch-sync";
import { MEDIA_POLL_MIN_MS, nextMediaPollDelay } from "@/lib/media/media-fingerprint";
import type { ConversationMessage, MediaCard } from "@/lib/storage/types";
import type { ChatChannel } from "./useChatChannel";

/** 照片 / 表情包的补生成、进度轮询与手动重试 */
export function useMediaRecovery(channel: ChatChannel) {
  const {
    activeGroupId,
    activeSlug,
    messages,
    streaming,
    applyServerMessages,
    activeGroupIdRef,
    activeSlugRef,
    setMessages,
    displayMessages,
    setOlderMessages,
  } = channel;
  const requestMediaRecover = useCallback(async (target: { slug?: string; groupId?: string }) => {
    try {
      await fetch("/api/media/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target),
      });
    } catch {
      // 补生成失败不影响聊天
    }
  }, []);

  // ── 照片 / 表情包的补生成与重试 ──────────────────────────────
  // 打开单聊 / 群聊时，请服务端把卡住或到点重试的图片重新排队（连不上生图服务时会标记「网络恢复后自动补发」）
  useEffect(() => {
    void requestMediaRecover(activeGroupId ? { groupId: activeGroupId } : { slug: activeSlug });
  }, [activeSlug, activeGroupId, requestMediaRecover]);

  // 还有图片在等结果时轮询进度：先问轻量的 /api/media/status 拿指纹，变了才拉完整消息；
  // 没变化时间隔从 4 秒逐步放慢到 15 秒，页面在后台时暂停；每 20 秒再请服务端检查一次要不要补发
  const mediaPending = messages.some((m) => hasPendingMedia(m.mediaCards));
  const mediaStreaming = Boolean(streaming);
  useEffect(() => {
    if (!mediaPending || mediaStreaming) return;
    const target = activeGroupId ? { groupId: activeGroupId } : { slug: activeSlug };
    const key = channelKey(target);
    const query = target.groupId
      ? `groupId=${encodeURIComponent(target.groupId)}`
      : `slug=${encodeURIComponent(target.slug || "")}`;
    const startedAt = Date.now();
    let lastRecoverAt = Date.now();
    let lastFingerprint: string | null = null;
    let delay = MEDIA_POLL_MIN_MS;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const schedule = (ms: number) => {
      if (cancelled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), ms);
    };

    const fetchFullMessages = async () => {
      try {
        const res = await fetch(
          target.groupId
            ? `/api/groups/${encodeURIComponent(target.groupId)}`
            : `/api/conversations?slug=${encodeURIComponent(target.slug || "")}&limit=100`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (cancelled || !data?.success || !Array.isArray(data.messages)) return;
        applyServerMessages(key, data.messages as ConversationMessage[], false);
      } catch {
        // 下次再刷
      }
    };

    const tick = async () => {
      if (cancelled) return;
      // 最多盯 15 分钟，避免一直刷新
      if (Date.now() - startedAt > 15 * 60_000) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        schedule(delay);
        return;
      }
      if (Date.now() - lastRecoverAt >= 20_000) {
        lastRecoverAt = Date.now();
        void requestMediaRecover(target);
      }
      let changed = true;
      try {
        const res = await fetch(`/api/media/status?${query}`, { cache: "no-store" });
        const data = await res.json();
        if (data?.success && typeof data.fingerprint === "string") {
          changed = data.fingerprint !== lastFingerprint;
          lastFingerprint = data.fingerprint;
        }
      } catch {
        // 拿不到指纹就当作有变化，退回拉完整消息
      }
      if (cancelled) return;
      if (changed) await fetchFullMessages();
      delay = nextMediaPollDelay(delay, changed);
      schedule(delay);
    };

    // 切回页面时立刻查一次，并把间隔重置为 4 秒
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      delay = MEDIA_POLL_MIN_MS;
      schedule(0);
    };
    document.addEventListener("visibilitychange", onVisibility);
    schedule(delay);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    mediaPending,
    mediaStreaming,
    activeSlug,
    activeGroupId,
    applyServerMessages,
    requestMediaRecover,
  ]);

  // 你点了「重试」：立刻重新生成这一张（不受自动重试次数限制）
  const handleRetryMedia = useCallback(
    async (messageId: string, cardIndex: number) => {
      const groupId = activeGroupIdRef.current;
      const channelSlug = activeSlugRef.current;
      const target = displayMessages.find((m) => m.id === messageId);
      const slug = groupId ? target?.fromBot?.slug : channelSlug;
      const personaSlug = !groupId && target?.fromBot?.slug ? target.fromBot.slug : undefined;
      if (!target || !slug) return;
      const isSameView = () =>
        activeGroupIdRef.current === groupId &&
        (Boolean(groupId) || activeSlugRef.current === channelSlug);
      const patchCard = (patch: Partial<MediaCard>) => {
        if (!isSameView()) return;
        const patchList = (list: ConversationMessage[]) =>
          list.map((m) => {
            if (m.id !== messageId || !m.mediaCards?.[cardIndex]) return m;
            const cards = [...m.mediaCards];
            cards[cardIndex] = { ...cards[cardIndex], ...patch };
            return { ...m, mediaCards: cards };
          });
        setMessages(patchList);
        setOlderMessages((prev) => prev && { ...prev, messages: patchList(prev.messages) });
      };
      patchCard({ status: "generating", waitingForNetwork: undefined, errorHint: undefined });
      try {
        const res = await fetch("/api/media/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug,
            ...(personaSlug ? { personaSlug } : {}),
            messageId,
            cardIndex,
            groupId: groupId || undefined,
            manual: true,
          }),
        });
        const data = await res.json();
        if (data?.card) patchCard(data.card);
        else patchCard({ status: "error", errorHint: data?.error || "还是没发出来" });
      } catch {
        patchCard({ status: "error", errorHint: "网络不太好，还是没发出来" });
      }
    },
    [activeGroupIdRef, activeSlugRef, displayMessages, setMessages, setOlderMessages]
  );

  return { requestMediaRecover, handleRetryMedia };
}
