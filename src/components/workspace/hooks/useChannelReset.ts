import { useEffect } from "react";
import type { ChatChannel } from "./useChatChannel";
import type { useMessageBurst } from "./useMessageBurst";
import type { useMomentUpdates } from "./useMomentUpdates";

/** 切换角色时收尾：上一个聊天没发的先发出去，清掉流式状态和各种定时器 */
export function useChannelReset(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof useMessageBurst>, "flushPendingBurst"> &
    Pick<ReturnType<typeof useMomentUpdates>, "momentCheckTimersRef">
) {
  const {
    activeSlugRef,
    activeSlug,
    activeGroupIdRef,
    setActiveGroupId,
    idleNudgeCountRef,
    streamSessionIdRef,
    streamAbortRef,
    setStreaming,
    loadedChannelSlugRef,
    setMessages,
    followupTimerRef,
    idleTimerRef,
  } = channel;
  const { flushPendingBurst, momentCheckTimersRef } = deps;
  useEffect(() => {
    activeSlugRef.current = activeSlug;
    if (activeSlug !== "master-bot" && activeGroupIdRef.current) {
      // 群聊挂在主 bot 下：切到其它角色（如快捷键）时自动退出群聊
      activeGroupIdRef.current = null;
      queueMicrotask(() => setActiveGroupId(null));
    }
    idleNudgeCountRef.current = 0;
    flushPendingBurst({ background: true });
    streamSessionIdRef.current += 1;
    // 切走时不 abort 底层 POST 请求，避免刚发出的消息在到达服务端前被掐断；流读取循环会自行 reader.cancel()
    streamAbortRef.current = null;
    queueMicrotask(() => setStreaming(null));
    // 切到另一个单聊角色：立刻清空上一个角色的消息，等新角色的记录加载完再显示
    if (!activeGroupIdRef.current && loadedChannelSlugRef.current !== activeSlug) {
      queueMicrotask(() => {
        if (!activeGroupIdRef.current && activeSlugRef.current === activeSlug) setMessages([]);
      });
    }
    if (followupTimerRef.current) {
      clearTimeout(followupTimerRef.current);
      followupTimerRef.current = null;
    }
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    momentCheckTimersRef.current.forEach((t) => clearTimeout(t));
    momentCheckTimersRef.current = [];
    return () => {
      flushPendingBurst({ background: true });
      streamSessionIdRef.current += 1;
      streamAbortRef.current = null;
      if (followupTimerRef.current) {
        clearTimeout(followupTimerRef.current);
        followupTimerRef.current = null;
      }
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      momentCheckTimersRef.current.forEach((t) => clearTimeout(t));
      momentCheckTimersRef.current = [];
    };
  }, [
    activeGroupIdRef,
    activeSlug,
    activeSlugRef,
    flushPendingBurst,
    followupTimerRef,
    idleNudgeCountRef,
    idleTimerRef,
    loadedChannelSlugRef,
    momentCheckTimersRef,
    setActiveGroupId,
    setMessages,
    setStreaming,
    streamAbortRef,
    streamSessionIdRef,
  ]);
}
