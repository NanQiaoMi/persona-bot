import { useCallback, useRef, useState } from "react";
import type { ChatChannel } from "./useChatChannel";

/** 朋友圈有没有新内容：未读标记与刷新信号 */
export function useMomentUpdates(channel: ChatChannel) {
  const { activeSlug } = channel;
  const [unreadMomentsBySlug, setUnreadMomentsBySlug] = useState<
    Record<string, boolean>
  >({});
  const [momentsRefreshSignalBySlug, setMomentsRefreshSignalBySlug] = useState<
    Record<string, number>
  >({});
  const latestMomentIdRef = useRef<Record<string, string>>({});
  const momentCheckTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  const checkMomentsUpdate = useCallback(
    async (slug: string, options?: { markUnreadIfChanged?: boolean }) => {
      try {
        const res = await fetch(
          `/api/personas/${encodeURIComponent(slug)}/moments`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (!data?.success || !Array.isArray(data.posts)) return;
        const topId = data.posts[0]?.id as string | undefined;
        if (!topId) return;
        const prevTopId = latestMomentIdRef.current[slug];
        if (!prevTopId) {
          latestMomentIdRef.current[slug] = topId;
          return;
        }
        if (topId !== prevTopId) {
          latestMomentIdRef.current[slug] = topId;
          if (options?.markUnreadIfChanged) {
            setUnreadMomentsBySlug((prev) => ({ ...prev, [slug]: true }));
          }
          setMomentsRefreshSignalBySlug((prev) => ({
            ...prev,
            [slug]: (prev[slug] || 0) + 1,
          }));
        }
      } catch {
        // Ignore silent moments polling error
      }
    },
    []
  );

  const handleClearUnreadMoments = useCallback(() => {
    setUnreadMomentsBySlug((prev) =>
      prev[activeSlug] ? { ...prev, [activeSlug]: false } : prev
    );
  }, [activeSlug]);

  const handleMomentsFeedLoaded = useCallback(
    (latestPostId?: string) => {
      if (latestPostId) {
        latestMomentIdRef.current[activeSlug] = latestPostId;
      }
      setUnreadMomentsBySlug((prev) =>
        prev[activeSlug] ? { ...prev, [activeSlug]: false } : prev
      );
    },
    [activeSlug]
  );

  return {
    checkMomentsUpdate,
    momentCheckTimersRef,
    unreadMomentsBySlug,
    momentsRefreshSignalBySlug,
    handleClearUnreadMoments,
    handleMomentsFeedLoaded,
  };
}
