import { readNewMessage } from "@/lib/ui/read-aloud";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ConversationMessage } from "@/lib/storage/types";
import type { ChatChannel } from "./useChatChannel";
import type { useGroupList } from "./useGroupList";
import type { useDrafts } from "./useDrafts";
import type { useMessageBurst } from "./useMessageBurst";

/** 群友自发闲聊：按节奏播放，你一开口就让路 */
export function useAmbientChat(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof useGroupList>, "loadGroups"> &
    Pick<ReturnType<typeof useDrafts>, "input"> &
    Pick<ReturnType<typeof useMessageBurst>, "pendingBurst">
) {
  const {
    activeGroupIdRef,
    setMessages,
    messagesRef,
    streamingRef,
    streaming,
    activeGroupId,
    inputRef,
  } = channel;
  const { loadGroups, input, pendingBurst } = deps;
  // 群里自己聊起来：记录你最后一次说话/打字的时间，按节奏播放角色们的自发闲聊
  const lastUserActivityRef = useRef<number>(0);
  const ambientInFlightRef = useRef(false);
  const [groupTyping, setGroupTyping] = useState<{ slug: string; name: string } | null>(null);
  const [newMessagesFromId, setNewMessagesFromId] = useState<string | null>(null);
  const pendingBurstRef = useRef(false);
  const ambientPlaybackRef = useRef<{
    groupId: string;
    items: Array<{ msg: ConversationMessage; delay: number }>;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);

  const appendGroupMessages = useCallback((groupId: string, incoming: ConversationMessage[]) => {
    if (activeGroupIdRef.current !== groupId || incoming.length === 0) return;
    setMessages((prev) => {
      const seen = new Set(prev.map((m) => m.id));
      const next = [...prev, ...incoming.filter((m) => !seen.has(m.id))];
      messagesRef.current = next;
      return next;
    });
  }, [activeGroupIdRef, messagesRef, setMessages]);

  /** 立刻把还没播放完的自发闲聊全部显示出来（你开口或切走时） */
  const flushAmbientPlayback = useCallback(() => {
    const pb = ambientPlaybackRef.current;
    if (!pb) return;
    setGroupTyping(null);
    if (pb.timer) clearTimeout(pb.timer);
    ambientPlaybackRef.current = null;
    appendGroupMessages(pb.groupId, pb.items.map((it) => it.msg));
  }, [appendGroupMessages]);

  const playAmbient = useCallback(
    (groupId: string, msgs: ConversationMessage[], delays: number[]) => {
      flushAmbientPlayback();
      const pb = {
        groupId,
        items: msgs.map((msg, i) => ({ msg, delay: Math.min(20_000, Math.max(0, delays[i] ?? 1500)) })),
        timer: null as ReturnType<typeof setTimeout> | null,
      };
      ambientPlaybackRef.current = pb;
      const step = () => {
        const next = pb.items[0];
        if (!next || ambientPlaybackRef.current !== pb) return;
        // 发出前一小段时间显示「XX 正在输入…」（系统提示不显示）
        const typingLead = next.msg.systemTip || !next.msg.fromBot ? 0 : Math.min(next.delay, 2600);
        const reveal = () => {
          if (ambientPlaybackRef.current !== pb) return;
          setGroupTyping(null);
          pb.items.shift();
          appendGroupMessages(groupId, [next.msg]);
          readNewMessage(next.msg, "");
          if (pb.items.length === 0) {
            ambientPlaybackRef.current = null;
            void loadGroups();
          } else {
            step();
          }
        };
        pb.timer = setTimeout(() => {
          if (ambientPlaybackRef.current !== pb) return;
          if (typingLead > 0 && next.msg.fromBot) {
            setGroupTyping({ slug: next.msg.fromBot.slug, name: next.msg.fromBot.name });
            pb.timer = setTimeout(reveal, typingLead);
          } else {
            reveal();
          }
        }, Math.max(0, next.delay - typingLead));
      };
      step();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appendGroupMessages, flushAmbientPlayback]
  );

  const requestAmbient = useCallback(
    async (groupId: string, mode: "idle" | "catchup") => {
      if (ambientInFlightRef.current) return;
      ambientInFlightRef.current = true;
      try {
        const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/ambient`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode, userIdleMs: Date.now() - lastUserActivityRef.current }),
        });
        const data = await res.json();
        if (!data?.success || !data.ok || !Array.isArray(data.messages)) return;
        if (activeGroupIdRef.current !== groupId) return;
        // 生成期间你开口了：不再播放，直接补上（顺序以服务端为准）
        if (mode === "catchup" || streamingRef.current || Date.now() - lastUserActivityRef.current < 5_000) {
          if (mode === "catchup" && data.messages[0]) {
            const firstId = data.messages[0].id as string;
            setNewMessagesFromId((prev) => prev ?? firstId);
          }
          appendGroupMessages(groupId, data.messages);
          void loadGroups();
        } else {
          playAmbient(groupId, data.messages, data.playbackDelays || []);
        }
      } catch {
        // 自发闲聊失败不打扰你
      } finally {
        ambientInFlightRef.current = false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appendGroupMessages, playAmbient]
  );

  useEffect(() => {
    lastUserActivityRef.current = Date.now();
  }, [input]);

  useEffect(() => {
    streamingRef.current = Boolean(streaming);
    pendingBurstRef.current = pendingBurst;
  });

  // 停在群里没说话时，大约每 15 秒看一次要不要有人起话题（服务端再按冷却与上限把关）
  useEffect(() => {
    if (!activeGroupId) return;
    lastUserActivityRef.current = Date.now();
    const timer = setInterval(() => {
      const gid = activeGroupIdRef.current;
      if (!gid || gid !== activeGroupId) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (streamingRef.current || pendingBurstRef.current || ambientPlaybackRef.current) return;
      if (inputRef.current.trim()) return;
      if (Date.now() - lastUserActivityRef.current < 75_000) return;
      void requestAmbient(gid, "idle");
    }, 15_000);
    return () => clearInterval(timer);
  }, [activeGroupId, activeGroupIdRef, inputRef, requestAmbient, streamingRef]);

  return {
    flushAmbientPlayback,
    setNewMessagesFromId,
    setGroupTyping,
    requestAmbient,
    lastUserActivityRef,
    groupTyping,
    newMessagesFromId,
  };
}
