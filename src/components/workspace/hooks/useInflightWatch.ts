import { useCallback, useRef, useState } from "react";
import { channelKey } from "@/lib/chat/switch-sync";
import type { ConversationMessage } from "@/lib/storage/types";
import { hasPendingMedia } from "@/lib/media/media-state";
import type { ChatChannel } from "./useChatChannel";
import type { useMediaRecovery } from "./useMediaRecovery";

/** 切回来时如果还有回复在后台生成，持续刷新到写完 */
export function useInflightWatch(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof useMediaRecovery>, "requestMediaRecover">
) {
  const {
    activeGroupIdRef,
    activeSlugRef,
    applyServerMessages,
    streamingRef,
    clientInflightCountByChannelRef,
  } = channel;
  const { requestMediaRecover } = deps;
  const checkInflightOnce = useCallback(async (target: { slug?: string; groupId?: string }) => {
    try {
      const query = target.groupId
        ? `groupId=${encodeURIComponent(target.groupId)}`
        : `slug=${encodeURIComponent(target.slug || "")}`;
      const res = await fetch(`/api/chat/inflight?${query}`, { cache: "no-store" });
      const data = await res.json();
      return Boolean(data?.inflight);
    } catch {
      return false;
    }
  }, []);

  // 切回来时如果这里还有回复在生成（你中途切走过），显示「正在输入」并持续刷新，直到写完
  const [backgroundTyping, setBackgroundTyping] = useState<string | null>(null);
  const inflightWatchRef = useRef(0);
  const watchInflight = useCallback(
    async (target: { slug?: string; groupId?: string }, label: string) => {
      const watchId = ++inflightWatchRef.current;
      const stillHere = () =>
        inflightWatchRef.current === watchId &&
        (target.groupId
          ? activeGroupIdRef.current === target.groupId
          : !activeGroupIdRef.current && activeSlugRef.current === target.slug);
      const query = target.groupId
        ? `groupId=${encodeURIComponent(target.groupId)}`
        : `slug=${encodeURIComponent(target.slug || "")}`;
      const key = channelKey(target);
      const reload = async (): Promise<ConversationMessage[] | null> => {
        const res = await fetch(
          target.groupId
            ? `/api/groups/${encodeURIComponent(target.groupId)}`
            : `/api/conversations?slug=${encodeURIComponent(target.slug || "")}&limit=100`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (stillHere() && data?.success && Array.isArray(data.messages)) {
          const list = data.messages as ConversationMessage[];
          applyServerMessages(key, list, false);
          return list;
        }
        return null;
      };
      try {
        for (let i = 0; i < 90 && stillHere(); i += 1) {
          // 你自己正在发消息、页面在实时接收时，交给实时推送显示
          if (streamingRef.current) break;
          const res = await fetch(`/api/chat/inflight?${query}`, { cache: "no-store" });
          const data = await res.json();
          if (!stillHere()) return;
          if (!data?.inflight) {
            if ((clientInflightCountByChannelRef.current[key] || 0) > 0 && i < 5) {
              setBackgroundTyping(label);
              await new Promise((r) => setTimeout(r, 400));
              continue;
            }
            const latest = await reload();
            if (latest && latest.some((m) => hasPendingMedia(m.mediaCards))) {
              void requestMediaRecover(target);
            }
            break;
          }
          setBackgroundTyping(data.label || label);
          await reload();
          await new Promise((r) => setTimeout(r, 2000));
        }
      } catch {
        // 查询失败不影响正常使用
      } finally {
        if (inflightWatchRef.current === watchId) setBackgroundTyping(null);
      }
    },
    [
      activeGroupIdRef,
      activeSlugRef,
      applyServerMessages,
      clientInflightCountByChannelRef,
      requestMediaRecover,
      streamingRef,
    ]
  );

  return { checkInflightOnce, watchInflight, backgroundTyping };
}
