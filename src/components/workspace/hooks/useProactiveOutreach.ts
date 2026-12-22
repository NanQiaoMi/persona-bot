import { useCallback, useEffect, useState } from "react";
import type { ConversationMessage } from "@/lib/storage/types";
import type { ChatChannel } from "./useChatChannel";
import type { useMessageBurst } from "./useMessageBurst";
import type { useDrafts } from "./useDrafts";
import type { usePersonaData } from "./usePersonaData";

/** TA 主动找你：聊着突然不回时的轻敲、定时主动消息与单聊未读 */
export function useProactiveOutreach(
  channel: ChatChannel,
  deps: { autoNudgeEnabled: boolean } &
    Pick<ReturnType<typeof useMessageBurst>, "pendingBurst"> &
    Pick<ReturnType<typeof useDrafts>, "input"> &
    Pick<ReturnType<typeof usePersonaData>, "loadPersonaList">
) {
  const {
    idleTimerRef,
    activeGroupId,
    streaming,
    followupTimerRef,
    messages,
    idleNudgeCountRef,
    activeSlug,
    activeSlugRef,
    setMessages,
    activeGroupIdRef,
  } = channel;
  const { autoNudgeEnabled, pendingBurst, input, loadPersonaList } = deps;
  useEffect(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (!autoNudgeEnabled) return;
    if (pendingBurst) return;
    if (activeGroupId) return;
    if (streaming) return;
    if (followupTimerRef.current) return;
    if (input.trim().length > 0) return;
    if (messages.length === 0) return;

    const lastMsg = messages[messages.length - 1];
    if (lastMsg.role !== "assistant") return;
    // 轻敲只用于「刚聊着突然不回」：TA 主动发来的消息你还没回、或者是好几分钟前的旧消息，都不追发
    if (lastMsg.proactive) return;
    const lastMsgAge = Date.now() - new Date(lastMsg.timestamp).getTime();
    if (Number.isFinite(lastMsgAge) && lastMsgAge > 10 * 60_000) return;
    if (idleNudgeCountRef.current >= 2) return;

    const nextCount = idleNudgeCountRef.current + 1;
    const delayMs = nextCount === 1 ? 45_000 : 120_000;
    const targetSlug = activeSlug;

    idleTimerRef.current = setTimeout(() => {
      idleTimerRef.current = null;
      if (activeSlugRef.current !== targetSlug) return;
      idleNudgeCountRef.current = nextCount;
      void fetch("/api/chat/proactive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: targetSlug,
          idleFollowup: true,
          idleSeconds: Math.round(delayMs / 1000),
          nudgeCount: nextCount,
          persist: true,
        }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (
            data?.success &&
            data.message &&
            activeSlugRef.current === targetSlug
          ) {
            setMessages((prev) => [...prev, data.message as ConversationMessage]);
            void loadPersonaList();
          }
        })
        .catch(() => {
          // Ignore background idle nudge error
        });
    }, delayMs);

    return () => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [
    autoNudgeEnabled,
    pendingBurst,
    activeSlug,
    activeGroupId,
    messages,
    streaming,
    input,
    loadPersonaList,
    idleTimerRef,
    followupTimerRef,
    idleNudgeCountRef,
    activeSlugRef,
    setMessages,
  ]);

  // ---- 所有 Bot 主动找你：单聊未读 + 定时检查 ----
  const [personaUnread, setPersonaUnread] = useState<Record<string, number>>({});
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem("personabot-persona-unread") || "{}");
      // 读本地存储只能在挂载后做（服务端渲染没有 window），放到微任务里避免同步 setState
      if (saved && typeof saved === "object") {
        // 刚打开时正开着的那个单聊不算未读
        if (!activeGroupIdRef.current) delete saved[activeSlugRef.current];
        queueMicrotask(() => setPersonaUnread(saved));
      }
    } catch {
      // 忽略损坏的本地记录
    }
  }, [activeGroupIdRef, activeSlugRef]);
  const updatePersonaUnread = useCallback(
    (fn: (prev: Record<string, number>) => Record<string, number>) => {
      setPersonaUnread((prev) => {
        const next = fn(prev);
        if (next === prev) return prev;
        try {
          window.localStorage.setItem("personabot-persona-unread", JSON.stringify(next));
        } catch {
          // 存不了就只在内存里
        }
        return next;
      });
    },
    []
  );
  // 打开某个单聊：TA 的未读清零（在切换的那一下做，不放进 effect）
  const clearPersonaUnread = useCallback(
    (slug: string) =>
      updatePersonaUnread((prev) => {
        if (!prev[slug]) return prev;
        const next = { ...prev };
        delete next[slug];
        return next;
      }),
    [updatePersonaUnread]
  );

  useEffect(() => {
    let stopped = false;
    const ask = async (mode: "tick" | "catchup") => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/proactive/tick", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode,
            activeSlug: activeGroupIdRef.current ? undefined : activeSlugRef.current,
          }),
        });
        const data = await res.json();
        const sent: Array<{ slug: string }> = Array.isArray(data?.sent) ? data.sent : [];
        if (stopped || sent.length === 0) return;
        updatePersonaUnread((prev) => {
          const next = { ...prev };
          for (const s of sent) {
            // 你此刻正开着 TA 的单聊就不算未读
            if (!activeGroupIdRef.current && s.slug === activeSlugRef.current) continue;
            next[s.slug] = Math.min(99, (next[s.slug] || 0) + 1);
          }
          return next;
        });
        void loadPersonaList();
      } catch {
        // 主动消息失败不影响使用
      }
    };
    // 刚打开：补上你不在时的；之后大约每 10 分钟例行看一次（服务端决定要不要、谁来）
    const first = setTimeout(() => void ask("catchup"), 12_000);
    const timer = setInterval(() => void ask("tick"), 10 * 60_000);
    // 从别的窗口切回来：离开够久的话服务端会补发
    const onVisible = () => {
      if (document.visibilityState === "visible") void ask("catchup");
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [activeGroupIdRef, activeSlugRef, loadPersonaList, updatePersonaUnread]);

  return { clearPersonaUnread, personaUnread };
}
