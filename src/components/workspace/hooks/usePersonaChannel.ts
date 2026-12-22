import { useEffect } from "react";
import { channelKey } from "@/lib/chat/switch-sync";
import type { ChatChannel } from "./useChatChannel";
import type { usePersonaData } from "./usePersonaData";
import type { useGroupList } from "./useGroupList";
import type { useInflightWatch } from "./useInflightWatch";
import type { useProactiveOutreach } from "./useProactiveOutreach";
import type { useMessageBurst } from "./useMessageBurst";

/** 打开与切换单聊 */
export function usePersonaChannel(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof usePersonaData>, "loadPersonaList" | "loadActivePersonaDetail"> &
    { markSplashStep: (step: "personas" | "groups" | "detail") => void } &
    Pick<ReturnType<typeof useGroupList>, "loadGroups"> &
    Pick<ReturnType<typeof useInflightWatch>, "checkInflightOnce" | "watchInflight"> &
    Pick<ReturnType<typeof useProactiveOutreach>, "clearPersonaUnread"> &
    Pick<ReturnType<typeof useMessageBurst>, "flushPendingBurst">
) {
  const {
    activeGroupIdRef,
    activeSlug,
    activeSlugRef,
    clientInflightCountByChannelRef,
    pendingLocalMsgsByChannelRef,
    streamSessionIdRef,
    setActiveGroupId,
    loadedChannelSlugRef,
    setMessages,
    setActiveSlug,
  } = channel;
  const {
    loadPersonaList,
    loadActivePersonaDetail,
    markSplashStep,
    loadGroups,
    checkInflightOnce,
    watchInflight,
    clearPersonaUnread,
    flushPendingBurst,
  } = deps;
  useEffect(() => {
    let active = true;
    const init = async () => {
      await Promise.all([
        loadPersonaList().then(() => markSplashStep("personas")),
        loadGroups().then(() => markSplashStep("groups")),
      ]);
      if (!active) return;
      if (!activeGroupIdRef.current) {
        // 先查 inflight 再拉聊天记录：避免服务端刚结束 inflight、消息却没拉到的竞态漏刷
        const key = channelKey({ slug: activeSlug });
        const isInflight = await checkInflightOnce({ slug: activeSlug });
        if (!active || activeGroupIdRef.current || activeSlugRef.current !== activeSlug) return;
        await loadActivePersonaDetail(activeSlug);
        markSplashStep("detail");
        const shouldWatch =
          isInflight ||
          (clientInflightCountByChannelRef.current[key] || 0) > 0 ||
          (pendingLocalMsgsByChannelRef.current[key]?.length || 0) > 0;
        if (active && !activeGroupIdRef.current && activeSlugRef.current === activeSlug && shouldWatch) {
          void watchInflight({ slug: activeSlug }, "对方");
        }
      } else {
        await loadActivePersonaDetail(activeSlug);
        markSplashStep("detail");
      }
    };
    init();
    return () => {
      active = false;
    };
  }, [
    activeSlug,
    loadPersonaList,
    loadGroups,
    loadActivePersonaDetail,
    checkInflightOnce,
    watchInflight,
    markSplashStep,
    activeGroupIdRef,
    activeSlugRef,
    clientInflightCountByChannelRef,
    pendingLocalMsgsByChannelRef,
  ]);

  const handleSelectPersona = (slug: string) => {
    clearPersonaUnread(slug);
    const wasInGroup = Boolean(activeGroupIdRef.current);
    if (!wasInGroup && slug === activeSlugRef.current) return;
    flushPendingBurst({ background: true });
    streamSessionIdRef.current += 1;
    activeGroupIdRef.current = null;
    setActiveGroupId(null);
    if (wasInGroup) {
      // 从群聊出来：列表里还是群消息，先清空，等这个角色自己的记录加载完再允许发送
      loadedChannelSlugRef.current = null;
      setMessages([]);
    }
    if (slug === activeSlug && wasInGroup) {
      // 从群聊回到同一个角色（群聊挂在主 bot 下，最常见的是回到主 bot）：
      // 角色没变，不会触发切换角色时的「还在生成就继续显示正在输入」，这里要自己接上，
      // 否则你在群里时还没写完的回复，回来后停在半截、也不再刷新
      void (async () => {
        const key = channelKey({ slug });
        const isInflight = await checkInflightOnce({ slug });
        if (activeGroupIdRef.current || activeSlugRef.current !== slug) return;
        await loadActivePersonaDetail(slug);
        const shouldWatch =
          isInflight ||
          (clientInflightCountByChannelRef.current[key] || 0) > 0 ||
          (pendingLocalMsgsByChannelRef.current[key]?.length || 0) > 0;
        if (!activeGroupIdRef.current && activeSlugRef.current === slug && shouldWatch) {
          void watchInflight({ slug }, "对方");
        }
      })();
    }
    setActiveSlug(slug);
  };

  return { handleSelectPersona };
}
