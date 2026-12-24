import { useCallback, useEffect, useRef, useState } from "react";
import { inQuietHours, notificationText } from "@/lib/proactive/background-notify";
import { createTabPresence, type TabPresence } from "@/lib/proactive/tab-presence";
import type { ConversationMessage, RuntimeSettings } from "@/lib/storage/types";
import type { ChatChannel } from "./useChatChannel";
import type { useMessageBurst } from "./useMessageBurst";
import type { useDrafts } from "./useDrafts";
import type { usePersonaData } from "./usePersonaData";

const UNREAD_KEY = "personabot-persona-unread";
const isVisible = () => document.visibilityState === "visible";
const canNotify = () => "Notification" in window && Notification.permission === "granted";

interface Incoming {
  slug: string;
  name: string;
  message: ConversationMessage;
}

function readUnread(): Record<string, number> {
  try {
    const saved = JSON.parse(window.localStorage.getItem(UNREAD_KEY) || "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

/** TA 主动找你：聊着突然不回时的轻敲、定时主动消息与单聊未读 */
export function useProactiveOutreach(
  channel: ChatChannel,
  deps: { autoNudgeEnabled: boolean } &
    Pick<ReturnType<typeof useMessageBurst>, "pendingBurst"> &
    Pick<ReturnType<typeof useDrafts>, "input"> &
    Pick<ReturnType<typeof usePersonaData>, "loadPersonaList" | "loadActivePersonaDetail">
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
    streamingRef,
  } = channel;
  const { autoNudgeEnabled, pendingBurst, input, loadPersonaList, loadActivePersonaDetail } = deps;

  // ---- 后台提醒：你没在看页面时，用系统通知告诉你 ----
  const presenceRef = useRef<TabPresence | null>(null);
  const openPersonaRef = useRef<(slug: string) => void>(() => {});
  const notifyIfAway = useCallback(async (items: Incoming[]) => {
    if (items.length === 0 || !canNotify() || !presenceRef.current) return;
    try {
      if (await presenceRef.current.anyoneVisible()) return;
      const data = await (await fetch("/api/settings", { cache: "no-store" })).json();
      const settings = (data?.settings as RuntimeSettings | undefined)?.backgroundNotify;
      if (!settings?.enabled || inQuietHours(settings, new Date())) return;
      for (const item of items) {
        const { title, body } = notificationText(item.name, item.message.content, settings.hideBody);
        const notification = new Notification(title, { body, icon: "/icon-192.png", tag: item.message.id });
        notification.onclick = () => {
          window.focus();
          openPersonaRef.current(item.slug);
          notification.close();
        };
      }
    } catch {
      // 弹不出通知时，未读数仍会显示
    }
  }, []);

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
            void notifyIfAway([{ slug: targetSlug, name: data.name || "TA", message: data.message }]);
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
    notifyIfAway,
  ]);

  // ---- 所有 Bot 主动找你：单聊未读 + 定时检查 ----
  const [personaUnread, setPersonaUnread] = useState<Record<string, number>>({});
  useEffect(() => {
    const saved = readUnread();
    // 刚打开时正开着的那个单聊不算未读
    if (!activeGroupIdRef.current) delete saved[activeSlugRef.current];
    // 读本地存储只能在挂载后做（服务端渲染没有 window），放到微任务里避免同步 setState
    queueMicrotask(() => setPersonaUnread(saved));
    // 别的标签页收到或读过消息，这里跟着更新
    const onStorage = (event: StorageEvent) => {
      if (event.key !== UNREAD_KEY) return;
      setPersonaUnread(readUnread());
      void loadPersonaList();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [activeGroupIdRef, activeSlugRef, loadPersonaList]);
  const updatePersonaUnread = useCallback(
    (fn: (prev: Record<string, number>) => Record<string, number>) => {
      setPersonaUnread((prev) => {
        const next = fn(prev);
        if (next === prev) return prev;
        try {
          window.localStorage.setItem(UNREAD_KEY, JSON.stringify(next));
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
    const presence = createTabPresence({ isVisible, locks: navigator.locks });
    presenceRef.current = presence;

    const reloadOpenChat = (slug: string) => {
      if (!streamingRef.current) void loadActivePersonaDetail(slug);
    };
    // 你不在时 TA 可能就在当前打开的单聊里发了消息：回来时补上并清掉未读
    const showMissed = () => {
      const slug = activeSlugRef.current;
      if (activeGroupIdRef.current || !readUnread()[slug]) return;
      clearPersonaUnread(slug);
      reloadOpenChat(slug);
    };

    const ask = async (mode: "tick" | "catchup" | "background") => {
      if (stopped) return;
      try {
        const res = await fetch("/api/proactive/tick", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode,
            // 后台时你没在看任何聊天，当前打开的那个角色也可以来找你
            activeSlug: mode === "background" || activeGroupIdRef.current ? undefined : activeSlugRef.current,
          }),
        });
        const data = await res.json();
        const sent: Incoming[] = Array.isArray(data?.sent) ? data.sent : [];
        if (stopped || sent.length === 0) return;
        // 生成要几十秒，这期间你可能已经回来、或切到了 TA 的单聊：直接显示，不算未读
        const openSlug = isVisible() && !activeGroupIdRef.current ? activeSlugRef.current : null;
        updatePersonaUnread((prev) => {
          const next = { ...prev };
          for (const s of sent) {
            if (s.slug !== openSlug) next[s.slug] = Math.min(99, (next[s.slug] || 0) + 1);
          }
          return next;
        });
        void loadPersonaList();
        if (openSlug && sent.some((s) => s.slug === openSlug)) reloadOpenChat(openSlug);
        if (mode === "background") void notifyIfAway(sent);
      } catch {
        // 主动消息失败不影响使用
      }
    };
    const check = async () => {
      if (isVisible()) return ask("tick");
      if (!canNotify() || !presence.isLeader() || (await presence.anyoneVisible())) return;
      return ask("background");
    };
    // 刚打开：补上你不在时的；之后大约每 10 分钟例行看一次（服务端决定要不要、谁来）
    const first = setTimeout(() => {
      if (isVisible()) void ask("catchup");
    }, 12_000);
    const timer = setInterval(() => void check(), 10 * 60_000);
    // 从别的窗口切回来：离开够久的话服务端会补发
    const onVisible = () => {
      if (!isVisible()) return;
      showMissed();
      void ask("catchup");
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      presence.close();
      presenceRef.current = null;
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [
    activeGroupIdRef,
    activeSlugRef,
    clearPersonaUnread,
    loadActivePersonaDetail,
    loadPersonaList,
    notifyIfAway,
    streamingRef,
    updatePersonaUnread,
  ]);

  return { clearPersonaUnread, openPersonaRef, personaUnread };
}
