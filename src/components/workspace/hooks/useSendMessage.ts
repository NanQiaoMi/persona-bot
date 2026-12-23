import type { ConversationMessage, PersonaMode } from "@/lib/storage/types";
import { channelKey, fetchChannelMessages, requestStopTurn } from "@/lib/chat/switch-sync";
import { useEffect } from "react";
import type { ChatChannel } from "./useChatChannel";
import type { useDrafts } from "./useDrafts";
import type { useAmbientChat } from "./useAmbientChat";
import type { useMessageBurst } from "./useMessageBurst";
import type { useStreamRequest } from "./useStreamRequest";
import type { useGroupList } from "./useGroupList";
import type { usePersonaData } from "./usePersonaData";

/** 发送、快捷发送、重新生成与清空聊天 */
export function useSendMessage(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof useDrafts>, "input" | "setInput"> &
    Pick<ReturnType<typeof useAmbientChat>, "flushAmbientPlayback" | "lastUserActivityRef"> &
    Pick<ReturnType<typeof useMessageBurst>, "clearScheduledFollowup" | "burstTimerRef" | "pendingBurstDataRef" | "setPendingBurst" | "scheduleBurstFlush"> &
    Pick<ReturnType<typeof useStreamRequest>, "runStreamRequest"> &
    { thinkMode: boolean; deepSearch: boolean } &
    Pick<ReturnType<typeof useGroupList>, "loadGroups"> &
    Pick<ReturnType<typeof usePersonaData>, "loadPersonaList">
) {
  const {
    streaming,
    activeGroupIdRef,
    loadedChannelSlugRef,
    activeSlugRef,
    activeMode,
    recordLocalUserMessage,
    messagesRef,
    setMessages,
    messages,
    inputRef,
    runStreamRequestRef,
    setActiveMode,
    streamAbortRef,
    streamSessionIdRef,
    applyServerMessages,
    pendingLocalMsgsByChannelRef,
    activeSlug,
    setOlderMessages,
  } = channel;
  const {
    input,
    setInput,
    flushAmbientPlayback,
    lastUserActivityRef,
    clearScheduledFollowup,
    burstTimerRef,
    pendingBurstDataRef,
    setPendingBurst,
    scheduleBurstFlush,
    runStreamRequest,
    thinkMode,
    deepSearch,
    loadGroups,
    loadPersonaList,
  } = deps;
  const handleSend = async (options?: {
    imageUrl?: string;
    requestPhoto?: boolean;
    requestSticker?: boolean;
    mentionedSlug?: string;
  }) => {
    const text =
      input.trim() ||
      (options?.requestSticker
        ? "发个适合现在氛围的表情包给我看看～"
        : options?.requestPhoto
          ? "发张你那边的随手拍给我看看呗 📸"
          : "");
    if (!text && !options?.imageUrl) return;
    if (streaming) return;
    // 刚切换角色、新角色的聊天记录还没加载完：先不发（输入框内容保留），避免带上上一个角色的消息
    if (!activeGroupIdRef.current && loadedChannelSlugRef.current !== activeSlugRef.current) return;
    // 你一开口：没播完的群友闲聊立刻显示，再发你的话
    flushAmbientPlayback();
    lastUserActivityRef.current = Date.now();

    const userMsg: ConversationMessage = {
      id: `msg_${Date.now()}_u`,
      role: "user",
      content: text || "[发送了一张图片]",
      timestamp: new Date().toISOString(),
      imageUrl: options?.imageUrl,
      mode: activeMode,
    };

    recordLocalUserMessage(
      channelKey({ slug: activeSlugRef.current, groupId: activeGroupIdRef.current }),
      userMsg
    );
    const nextHistory = [...messagesRef.current, userMsg];
    messagesRef.current = nextHistory;
    setMessages(nextHistory);
    setInput("");
    clearScheduledFollowup();

    // 要照片 / 表情包 / @ 某人是明确指令，立刻发；普通聊天等一下看还有没有下一条
    const isDirective =
      options?.requestPhoto || options?.requestSticker || options?.mentionedSlug;
    if (isDirective) {
      if (burstTimerRef.current) clearTimeout(burstTimerRef.current);
      burstTimerRef.current = null;
      pendingBurstDataRef.current = null;
      setPendingBurst(false);
      await runStreamRequest(nextHistory, activeMode, {
        requestPhoto: options?.requestPhoto,
        requestSticker: options?.requestSticker,
        mentionedSlug: options?.mentionedSlug,
      });
      return;
    }
    pendingBurstDataRef.current = {
      slug: activeSlugRef.current,
      groupId: activeGroupIdRef.current,
      mode: activeMode,
      thinkMode,
      deepSearch,
      messages: nextHistory,
    };
    scheduleBurstFlush(burstTimerRef.current ? false : true);
  };

  useEffect(() => {
    messagesRef.current = messages;
    inputRef.current = input;
    runStreamRequestRef.current = runStreamRequest;
  });

  const handleQuickSend = async (
    text: string,
    options?: { deepSearch?: boolean }
  ) => {
    if (!text.trim() || streaming) return;
    if (!activeGroupIdRef.current && loadedChannelSlugRef.current !== activeSlugRef.current) return;
    // 快捷入口要求联网时只对这一条生效，不再顺手把联网开关一直打开
    const userMsg: ConversationMessage = {
      id: `msg_${Date.now()}_u`,
      role: "user",
      content: text.trim(),
      timestamp: new Date().toISOString(),
      mode: activeMode,
    };
    recordLocalUserMessage(
      channelKey({ slug: activeSlugRef.current, groupId: activeGroupIdRef.current }),
      userMsg
    );
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    await runStreamRequest(nextHistory, activeMode, {
      deepSearchOverride: options?.deepSearch,
    });
  };

  const handleRegenerate = async (
    msgIndex: number,
    overrideMode?: PersonaMode
  ) => {
    if (streaming) return;
    if (activeGroupIdRef.current) return;
    const modeToUse = overrideMode || activeMode;
    if (overrideMode) {
      setActiveMode(overrideMode);
    }
    let truncateIdx = msgIndex;
    while (truncateIdx > 0 && messages[truncateIdx - 1]?.role === "assistant") {
      truncateIdx -= 1;
    }
    const truncated = messages.slice(0, truncateIdx);
    if (truncated.length === 0) return;
    const slug = activeSlugRef.current;
    // TA 自己主动来找你的消息不是对这句话的回复，留在界面上
    setMessages([...truncated, ...messages.slice(truncateIdx).filter((m) => m.proactive)]);
    await runStreamRequest(truncated, modeToUse, { regenerate: true });
    // 以服务端为准刷新一次：没生成成功时，原来的回复要重新显示出来
    const sessionId = streamSessionIdRef.current;
    const latest = await fetchChannelMessages({ slug });
    if (latest && streamSessionIdRef.current === sessionId && activeSlugRef.current === slug && !activeGroupIdRef.current) {
      applyServerMessages(channelKey({ slug }), latest, false);
    }
  };

  const handleClearHistory = async () => {
    setOlderMessages(null);
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    clearScheduledFollowup();
    // 先停掉还在写的一轮，免得清空后又冒出一条回复
    await requestStopTurn({ slug: activeSlugRef.current, groupId: activeGroupIdRef.current });
    const key = channelKey({ slug: activeSlugRef.current, groupId: activeGroupIdRef.current });
    delete pendingLocalMsgsByChannelRef.current[key];
    if (
      pendingBurstDataRef.current &&
      channelKey({
        slug: pendingBurstDataRef.current.slug,
        groupId: pendingBurstDataRef.current.groupId,
      }) === key
    ) {
      if (burstTimerRef.current) {
        clearTimeout(burstTimerRef.current);
        burstTimerRef.current = null;
      }
      pendingBurstDataRef.current = null;
      setPendingBurst(false);
    }
    if (activeGroupIdRef.current) {
      const gid = activeGroupIdRef.current;
      try {
        await fetch(`/api/groups/${encodeURIComponent(gid)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clearMessages: true }),
        });
        setMessages([]);
        await loadGroups();
      } catch (err) {
        console.error("Failed to clear group messages:", err);
      }
      return;
    }
    try {
      await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: activeSlug,
          messages: [],
        }),
      });
      setMessages([]);
      await loadPersonaList();
    } catch (err) {
      console.error("Failed to clear history:", err);
    }
  };

  return { handleSend, handleQuickSend, handleClearHistory, handleRegenerate };
}
