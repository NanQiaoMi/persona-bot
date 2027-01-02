import { stopReading, unlockSpeech } from "@/lib/ui/read-aloud";
import type { ConversationMessage, MessageQuote, PersonaMode } from "@/lib/storage/types";
import { channelKey, fetchChannelMessages, requestStopTurn } from "@/lib/chat/switch-sync";
import { isReplyToYou } from "@/lib/chat/last-turn";
import { writeEditDraft } from "@/lib/chat/edit-draft";
import { showToast } from "@/lib/ui/feedback";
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
    Pick<ReturnType<typeof usePersonaData>, "loadPersonaList" | "personas">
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
    personas,
  } = deps;
  const handleSend = async (options?: {
    imageUrl?: string;
    requestPhoto?: boolean;
    requestSticker?: boolean;
    mentionedSlug?: string;
    quote?: MessageQuote;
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
    // 你一开口：正在读的马上停
    stopReading();
    unlockSpeech();
    // 没播完的群友闲聊立刻显示，再发你的话
    flushAmbientPlayback();
    lastUserActivityRef.current = Date.now();

    const userMsg: ConversationMessage = {
      id: `msg_${Date.now()}_u`,
      role: "user",
      content: text || "[发送了一张图片]",
      timestamp: new Date().toISOString(),
      imageUrl: options?.imageUrl,
      quote: options?.quote,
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
    unlockSpeech();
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

  const isViewing = (key: string) =>
    channelKey({ slug: activeSlugRef.current, groupId: activeGroupIdRef.current }) === key;

  /** 重新生成最后一轮（单聊、群聊都行）。以最后一句你说的话为准，不看列表序号：列表里可能还有翻出来的旧消息 */
  const handleRegenerate = async (overrideMode?: PersonaMode) => {
    if (streaming) return;
    const lastUserIdx = messages.findLastIndex((m) => m.role === "user");
    if (lastUserIdx === -1) return;
    unlockSpeech();
    flushAmbientPlayback();
    lastUserActivityRef.current = Date.now();
    const modeToUse = overrideMode || activeMode;
    if (overrideMode) setActiveMode(overrideMode);
    const truncated = messages.slice(0, lastUserIdx + 1);
    const target = { slug: activeSlugRef.current, groupId: activeGroupIdRef.current };
    const key = channelKey(target);
    // TA 自己主动来找你的、群友自己聊起来的不是对这句话的回复，留在界面上
    setMessages((prev) => prev.filter((m, i) => i <= prev.findLastIndex((x) => x.role === "user") || !isReplyToYou(m)));
    await runStreamRequest(truncated, modeToUse, { regenerate: true });
    // 以服务端为准刷新一次：没生成成功时，原来的回复要重新显示出来
    const sessionId = streamSessionIdRef.current;
    const latest = await fetchChannelMessages(target);
    if (streamSessionIdRef.current !== sessionId || !isViewing(key)) return;
    if (latest) applyServerMessages(key, latest, false);
    // 连服务都连不上：没有新回复时把原来的放回来
    else setMessages((prev) => (prev[prev.length - 1]?.role === "user" ? messages : prev));
  };

  /**
   * 改你说的最后一句再发一次（单聊、群聊都行）。返回 false 表示没换成，原话和旧回复都还在。
   */
  const handleEditResend = async (messageId: string, text: string): Promise<boolean> => {
    if (streaming || pendingBurstDataRef.current) return false;
    const lastUserIdx = messages.findLastIndex((m) => m.role === "user");
    const original = messages[lastUserIdx];
    if (!original || original.id !== messageId) return false;
    unlockSpeech();
    flushAmbientPlayback();
    const target = { slug: activeSlugRef.current, groupId: activeGroupIdRef.current };
    const key = channelKey(target);
    lastUserActivityRef.current = Date.now();
    const edited: ConversationMessage = {
      ...original,
      id: `msg_${Date.now()}_u`,
      content: text,
      timestamp: new Date().toISOString(),
      mode: activeMode,
    };
    const before = messages.slice(0, lastUserIdx);
    const mentioned = personas.find((p) => p.slug !== target.slug && text.includes(`@${p.name}`));
    setMessages((prev) => {
      const at = prev.findLastIndex((m) => m.role === "user");
      return [...prev.slice(0, at), ...prev.slice(at + 1).filter((m) => !isReplyToYou(m)), edited];
    });
    await runStreamRequest([...before, edited], activeMode, { editOf: original, mentionedSlug: mentioned?.slug });

    const latest = await fetchChannelMessages(target);
    const applied = Boolean(latest?.some((m) => m.role === "user" && m.timestamp === edited.timestamp));
    if (applied) {
      // 原话已经换掉，别再当成「还没存上的消息」补回来
      const pending = pendingLocalMsgsByChannelRef.current[key];
      if (pending) pendingLocalMsgsByChannelRef.current[key] = pending.filter((m) => m.id !== original.id);
    }
    if (!isViewing(key)) return applied;
    if (latest) applyServerMessages(key, latest, false);
    else setMessages((prev) => (prev[prev.length - 1]?.role === "user" ? messages : prev));
    return applied;
  };

  const handleClearHistory = async () => {
    stopReading();
    const target = { slug: activeSlugRef.current, groupId: activeGroupIdRef.current };
    const key = channelKey(target);
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    clearScheduledFollowup();
    // 先停掉还在写的一轮，免得清空后又冒出一条回复
    await requestStopTurn(target);
    if (pendingBurstDataRef.current && channelKey(pendingBurstDataRef.current) === key) {
      if (burstTimerRef.current) {
        clearTimeout(burstTimerRef.current);
        burstTimerRef.current = null;
      }
      pendingBurstDataRef.current = null;
      setPendingBurst(false);
    }
    try {
      const res = target.groupId
        ? await fetch(`/api/groups/${encodeURIComponent(target.groupId)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ clearMessages: true }),
          })
        : await fetch("/api/conversations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ slug: target.slug, messages: [] }),
          });
      const data = await res.json();
      if (!data?.success) throw new Error("clear failed");
      delete pendingLocalMsgsByChannelRef.current[key];
      writeEditDraft(key, null);
      if (isViewing(key)) {
        setOlderMessages(null);
        setMessages([]);
      }
      const clearedId: string | undefined = data.clearedId;
      if (clearedId) {
        showToast("已清空，7 天内可在「聊天记录」里恢复", "success", {
          label: "撤回",
          onClick: () => void handleRestoreHistory(target, clearedId),
        });
      }
      await (target.groupId ? loadGroups() : loadPersonaList());
    } catch (err) {
      console.error("Failed to clear history:", err);
      showToast("没清空成功，请再试一次", "error");
    }
  };

  /** 恢复清空过的聊天；清空之后新聊的接在后面 */
  const handleRestoreHistory = async (
    target: { slug: string; groupId?: string | null },
    clearedId: string
  ): Promise<boolean> => {
    const key = channelKey(target);
    try {
      const res = await fetch("/api/history/cleared", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(target.groupId ? { groupId: target.groupId } : { slug: target.slug }), id: clearedId }),
      });
      const data = await res.json();
      if (!data?.success) throw new Error(data?.error || "restore failed");
      const latest = await fetchChannelMessages(target);
      if (latest && isViewing(key)) {
        setOlderMessages(null);
        applyServerMessages(key, latest, false);
      }
      showToast("聊天已恢复");
      await (target.groupId ? loadGroups() : loadPersonaList());
      return true;
    } catch (err) {
      console.error("Failed to restore history:", err);
      showToast("没恢复成功，请再试一次", "error");
      return false;
    }
  };

  return { handleSend, handleQuickSend, handleClearHistory, handleRestoreHistory, handleRegenerate, handleEditResend };
}
