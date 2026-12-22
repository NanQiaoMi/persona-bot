import { useCallback, useRef, useState } from "react";
import {
  type PendingBurstSnapshot,
  buildStreamRequestBody,
  channelKey,
  fetchChannelMessages,
  historyAfterWaiting,
  postChatStream,
} from "@/lib/chat/switch-sync";
import type { ChatChannel } from "./useChatChannel";

/** 连发合并：等你说完再一起发出去；切走时改为后台发送 */
export function useMessageBurst(channel: ChatChannel) {
  const {
    activeGroupIdRef,
    activeSlugRef,
    runStreamRequestRef,
    trackClientInflight,
    inputRef,
    followupTimerRef,
    idleTimerRef,
  } = channel;
  // 连发合并：发出一条后先等一小会儿，期间再发的消息合并成同一轮让对方一起回
  const burstTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const burstStartedAtRef = useRef<number>(0);
  const [pendingBurst, setPendingBurst] = useState(false);
  const pendingBurstDataRef = useRef<PendingBurstSnapshot | null>(null);

  const flushPendingBurst = useCallback((options?: { background?: boolean }) => {
    if (burstTimerRef.current) {
      clearTimeout(burstTimerRef.current);
      burstTimerRef.current = null;
    }
    const snapshot = pendingBurstDataRef.current;
    pendingBurstDataRef.current = null;
    queueMicrotask(() => setPendingBurst(false));
    if (!snapshot) return;

    const sameTarget =
      activeGroupIdRef.current === snapshot.groupId &&
      (Boolean(snapshot.groupId) || activeSlugRef.current === snapshot.slug);

    if (!options?.background && sameTarget && runStreamRequestRef.current) {
      void runStreamRequestRef.current(snapshot.messages, snapshot.mode);
      return;
    }

    // 切走对话或后台发送：不绑定当前页 AbortController，收到响应头再 cancel body 让服务端跳延迟并立刻存档生图
    const key = channelKey({ slug: snapshot.slug, groupId: snapshot.groupId });
    const req = postChatStream(async (attempt) =>
      buildStreamRequestBody(
        attempt === 0
          ? snapshot
          : {
              ...snapshot,
              messages: historyAfterWaiting(snapshot.messages, await fetchChannelMessages(snapshot)),
            }
      )
    )
      .then((res) => {
        void res.body?.cancel().catch(() => {});
      })
      .catch(() => {});
    trackClientInflight(key, req);
  }, [activeGroupIdRef, activeSlugRef, runStreamRequestRef, trackClientInflight]);

  /**
   * 安排「这一轮」真正发出去的时间：每来一条新消息就重新等 BURST_WINDOW_MS；
   * 到点时如果还在输入框里打字，再多等一会儿，但总等待不超过 BURST_MAX_WAIT_MS。
   */
  const scheduleBurstFlush = useCallback((isFirstInBurst: boolean) => {
    const BURST_WINDOW_MS = 1600;
    const TYPING_EXTEND_MS = 1200;
    const BURST_MAX_WAIT_MS = 7000;
    if (isFirstInBurst) burstStartedAtRef.current = Date.now();
    if (burstTimerRef.current) clearTimeout(burstTimerRef.current);
    setPendingBurst(true);
    const slugAtSchedule = activeSlugRef.current;
    const groupAtSchedule = activeGroupIdRef.current;

    const tick = (delay: number) => {
      burstTimerRef.current = setTimeout(() => {
        if (
          activeSlugRef.current !== slugAtSchedule ||
          activeGroupIdRef.current !== groupAtSchedule
        ) {
          flushPendingBurst({ background: true });
          return;
        }
        const waited = Date.now() - burstStartedAtRef.current;
        if (inputRef.current.trim() && waited < BURST_MAX_WAIT_MS) {
          tick(TYPING_EXTEND_MS);
          return;
        }
        flushPendingBurst({ background: false });
      }, delay);
    };
    tick(BURST_WINDOW_MS);
  }, [activeGroupIdRef, activeSlugRef, flushPendingBurst, inputRef]);

  const clearScheduledFollowup = useCallback(() => {
    if (followupTimerRef.current) {
      clearTimeout(followupTimerRef.current);
      followupTimerRef.current = null;
    }
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, [followupTimerRef, idleTimerRef]);

  return {
    flushPendingBurst,
    pendingBurst,
    clearScheduledFollowup,
    burstTimerRef,
    pendingBurstDataRef,
    setPendingBurst,
    scheduleBurstFlush,
  };
}
