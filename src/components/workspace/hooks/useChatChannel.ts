import { useCallback, useMemo, useRef, useState } from "react";
import type {
  ConversationMessage,
  PersonaMode,
} from "@/lib/storage/types";
import type { StreamingState } from "@/lib/chat/stream-state";
import { slideOlder, withOlder, type OlderMessages } from "@/lib/chat/history-window";
import { channelKey, mergeServerWithLocalPending, pruneSavedPendingMessages } from "@/lib/chat/switch-sync";

/** 当前聊天的公共状态：正在看哪个角色 / 群、消息列表、流式进度，以及各处共用的 ref。只存状态，不发请求 */
export function useChatChannel(initialSlug?: string) {
  const [activeSlug, setActiveSlug] = useState<string>(
    initialSlug || "lu-xi"
  );
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  // 往上翻出来的旧消息。只用于显示，不参与同步，也不发给模型
  const [olderMessages, setOlderMessages] = useState<OlderMessages | null>(null);
  const displayMessages = useMemo(
    () => withOlder(olderMessages, channelKey({ slug: activeSlug, groupId: activeGroupId }), messages),
    [activeGroupId, activeSlug, messages, olderMessages]
  );
  const [activeMode, setActiveMode] = useState<PersonaMode>("fun");
  const activeSlugRef = useRef(activeSlug);
  const activeGroupIdRef = useRef<string | null>(null);
  const followupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleNudgeCountRef = useRef<number>(0);
  // 已经加载好聊天记录的单聊角色：刚切换、新记录还没到之前不允许发送，防止把上一个角色的消息当上下文发出去
  const loadedChannelSlugRef = useRef<string | null>(null);
  const streamingRef = useRef(false);
  const messagesRef = useRef<ConversationMessage[]>([]);
  const inputRef = useRef("");
  const streamAbortRef = useRef<AbortController | null>(null);
  const streamSessionIdRef = useRef(0);
  const pendingLocalMsgsByChannelRef = useRef<Record<string, ConversationMessage[]>>({});
  const clientInflightCountByChannelRef = useRef<Record<string, number>>({});
  const runStreamRequestRef = useRef<
    | ((
        history: ConversationMessage[],
        mode: PersonaMode,
        options?: { kickoff?: boolean }
      ) => Promise<void>)
    | null
  >(null);

  const recordLocalUserMessage = useCallback((key: string, msg: ConversationMessage) => {
    const prev = pendingLocalMsgsByChannelRef.current[key] || [];
    pendingLocalMsgsByChannelRef.current[key] = [...prev, msg].slice(-10);
  }, []);

  const applyServerMessages = useCallback(
    (key: string, serverMessages: ConversationMessage[], fallbackEmpty = false) => {
      const remaining = pruneSavedPendingMessages(
        pendingLocalMsgsByChannelRef.current[key] || [],
        serverMessages
      );
      if (remaining.length > 0) {
        pendingLocalMsgsByChannelRef.current[key] = remaining;
      } else {
        delete pendingLocalMsgsByChannelRef.current[key];
      }
      const prevLive = messagesRef.current;
      setOlderMessages((prev) => (prev?.key === key ? slideOlder(prev, prevLive, serverMessages) : null));
      setMessages((prev) => {
        if (serverMessages.length === 0 && remaining.length === 0) {
          return fallbackEmpty ? [] : prev;
        }
        return mergeServerWithLocalPending(prev, serverMessages, remaining);
      });
    },
    []
  );

  const trackClientInflight = useCallback((key: string, promise: Promise<unknown>) => {
    clientInflightCountByChannelRef.current[key] =
      (clientInflightCountByChannelRef.current[key] || 0) + 1;
    void promise.finally(() => {
      const next = (clientInflightCountByChannelRef.current[key] || 1) - 1;
      if (next <= 0) delete clientInflightCountByChannelRef.current[key];
      else clientInflightCountByChannelRef.current[key] = next;
    });
  }, []);

  const [streaming, setStreaming] = useState<StreamingState | null>(null);

  return {
    activeSlug,
    activeGroupId,
    activeSlugRef,
    setActiveMode,
    activeGroupIdRef,
    applyServerMessages,
    loadedChannelSlugRef,
    setMessages,
    messages,
    displayMessages,
    olderMessages,
    setOlderMessages,
    runStreamRequestRef,
    trackClientInflight,
    inputRef,
    followupTimerRef,
    idleTimerRef,
    setActiveGroupId,
    idleNudgeCountRef,
    streamSessionIdRef,
    streamAbortRef,
    setStreaming,
    streaming,
    streamingRef,
    clientInflightCountByChannelRef,
    messagesRef,
    pendingLocalMsgsByChannelRef,
    setActiveSlug,
    activeMode,
    recordLocalUserMessage,
  };
}

export type ChatChannel = ReturnType<typeof useChatChannel>;
