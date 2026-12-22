import { useEffect, useRef, useState } from "react";
import { channelKey } from "@/lib/chat/switch-sync";
import type { ConversationMessage } from "@/lib/storage/types";
import { showToast } from "@/lib/ui/feedback";
import { draftKey } from "@/lib/chat/drafts";
import type { ChatChannel } from "./useChatChannel";
import type { useAmbientChat } from "./useAmbientChat";
import type { useMessageBurst } from "./useMessageBurst";
import type { useInflightWatch } from "./useInflightWatch";
import type { usePersonaData } from "./usePersonaData";
import type { useGroupList } from "./useGroupList";
import type { useDrafts } from "./useDrafts";
import type { usePersonaChannel } from "./usePersonaChannel";

/** 进入、新建、删除群聊 */
export function useGroupChannel(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof useAmbientChat>, "flushAmbientPlayback" | "setNewMessagesFromId" | "setGroupTyping" | "requestAmbient"> &
    Pick<ReturnType<typeof useMessageBurst>, "flushPendingBurst"> &
    Pick<ReturnType<typeof useInflightWatch>, "checkInflightOnce" | "watchInflight"> &
    Pick<ReturnType<typeof usePersonaData>, "loadActivePersonaDetail"> &
    Pick<ReturnType<typeof useGroupList>, "groupSeenRef" | "loadGroups"> &
    Pick<ReturnType<typeof useDrafts>, "setDraft"> &
    Pick<ReturnType<typeof usePersonaChannel>, "handleSelectPersona">
) {
  const {
    setStreaming,
    activeGroupIdRef,
    activeGroupId,
    streamSessionIdRef,
    streamAbortRef,
    setActiveGroupId,
    setMessages,
    activeSlugRef,
    applyServerMessages,
    clientInflightCountByChannelRef,
    pendingLocalMsgsByChannelRef,
    runStreamRequestRef,
    activeMode,
    loadedChannelSlugRef,
    setActiveSlug,
  } = channel;
  const {
    flushAmbientPlayback,
    setNewMessagesFromId,
    setGroupTyping,
    requestAmbient,
    flushPendingBurst,
    checkInflightOnce,
    watchInflight,
    loadActivePersonaDetail,
    groupSeenRef,
    loadGroups,
    setDraft,
    handleSelectPersona,
  } = deps;
  // 刚点进群、群消息还没拉回来：主区域只显示群加载骨架，不能闪出 bot 的欢迎页
  const [groupLoadingId, setGroupLoadingId] = useState<string | null>(null);
  const [showCreateGroup, setShowCreateGroup] = useState(false);

  // 进入 / 退出群聊：切换消息列表；新建的群自动让主 bot 开场
  const kickoffDoneRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    flushAmbientPlayback();
    queueMicrotask(() => {
      setNewMessagesFromId(null);
      setGroupTyping(null);
      setStreaming(null);
    });
    activeGroupIdRef.current = activeGroupId;
    flushPendingBurst({ background: true });
    streamSessionIdRef.current += 1;
    streamAbortRef.current = null;
    if (!activeGroupId) return;
    let cancelled = false;
    void (async () => {
      try {
        const key = channelKey({ groupId: activeGroupId });
        const isInflight = await checkInflightOnce({ groupId: activeGroupId });
        if (cancelled || activeGroupIdRef.current !== activeGroupId) return;
        const res = await fetch(`/api/groups/${encodeURIComponent(activeGroupId)}`, {
          cache: "no-store",
        });
        const data = await res.json();
        if (cancelled || activeGroupIdRef.current !== activeGroupId) return;
        setGroupLoadingId((prev) => (prev === activeGroupId ? null : prev));
        if (!data.success) {
          // 群不存在了：退回主 bot，并重新加载主 bot 自己的聊天记录（否则会一直不让发送）
          activeGroupIdRef.current = null;
          setActiveGroupId(null);
          setMessages([]);
          void loadActivePersonaDetail(activeSlugRef.current);
          return;
        }
        const groupMessages: ConversationMessage[] = Array.isArray(data.messages)
          ? data.messages
          : [];
        applyServerMessages(key, groupMessages, true);
        // 「以下为新消息」：从你上次看到的那条之后第一条群友消息开始
        const seenId = groupSeenRef.current[activeGroupId];
        const seenIdx = seenId ? groupMessages.findIndex((m) => m.id === seenId) : -1;
        const firstUnread =
          seenIdx >= 0 ? groupMessages.slice(seenIdx + 1).find((m) => m.role !== "user") : undefined;
        setNewMessagesFromId(firstUnread?.id ?? null);
        const shouldWatch =
          isInflight ||
          (clientInflightCountByChannelRef.current[key] || 0) > 0 ||
          (pendingLocalMsgsByChannelRef.current[key]?.length || 0) > 0;
        if (
          data.group?.pendingKickoff &&
          groupMessages.length === 0 &&
          !kickoffDoneRef.current.has(activeGroupId)
        ) {
          kickoffDoneRef.current.add(activeGroupId);
          await runStreamRequestRef.current?.([], activeMode, { kickoff: true });
        } else if (shouldWatch) {
          void watchInflight({ groupId: activeGroupId }, "群里有人");
        }
        if (!data.group?.pendingKickoff && groupMessages.length > 0) {
          // 隔了一段时间再打开：补上你不在时大家聊的（服务端判断空档是否够长）
          void requestAmbient(activeGroupId, "catchup");
        }
      } catch (err) {
        console.error("Failed to load group:", err);
        // 拉取失败也要收起骨架，避免一直卡在加载态
        if (activeGroupIdRef.current === activeGroupId) {
          setGroupLoadingId((prev) => (prev === activeGroupId ? null : prev));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroupId]);

  const handleSelectGroup = (groupId: string) => {
    if (activeGroupIdRef.current === groupId) return;
    loadedChannelSlugRef.current = null;
    flushPendingBurst({ background: true });
    streamSessionIdRef.current += 1;
    activeGroupIdRef.current = groupId;
    setMessages([]);
    setGroupLoadingId(groupId);
    setActiveSlug("master-bot");
    setActiveGroupId(groupId);
  };

  const handleCreateGroup = async (input: {
    name: string;
    memberSlugs: string[];
    topic?: string;
  }) => {
    const res = await fetch("/api/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const data = await res.json();
    if (!data.success || !data.group) {
      throw new Error(data?.error?.message || "建群失败");
    }
    await loadGroups();
    setShowCreateGroup(false);
    handleSelectGroup(data.group.id);
  };

  const handleDeleteGroup = async (groupId: string) => {
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error("Failed to delete group:", err);
      showToast("删除群聊失败，请稍后重试", "error");
      return;
    }
    setDraft(draftKey({ slug: "master-bot", groupId }), "");
    if (activeGroupIdRef.current === groupId) {
      handleSelectPersona("master-bot");
    }
    await loadGroups();
  };

  return {
    handleSelectGroup,
    setShowCreateGroup,
    handleDeleteGroup,
    groupLoadingId,
    showCreateGroup,
    handleCreateGroup,
  };
}
