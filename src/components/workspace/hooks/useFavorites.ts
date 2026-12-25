import type { ConversationMessage } from "@/lib/storage/types";
import { showToast } from "@/lib/ui/feedback";
import type { ChatChannel } from "./useChatChannel";

/** 收藏 / 取消收藏一条消息：先改界面，没存上再改回来 */
export function useFavorites(channel: ChatChannel, onShowFavorites: () => void) {
  const { activeSlugRef, activeGroupIdRef, setMessages, setOlderMessages } = channel;

  const toggleFavorite = async (msg: ConversationMessage) => {
    const on = !msg.favoritedAt;
    // 消息 id 不会在两个聊天里重复，切走之后再改回来也不会改错
    const apply = (favoritedAt: string | undefined) => {
      const patch = (list: ConversationMessage[]) =>
        list.map((m) => (m.id === msg.id ? { ...m, favoritedAt } : m));
      setMessages(patch);
      setOlderMessages((prev) => prev && { ...prev, messages: patch(prev.messages) });
    };
    apply(on ? new Date().toISOString() : undefined);
    try {
      const res = await fetch("/api/favorites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(activeGroupIdRef.current ? { groupId: activeGroupIdRef.current } : { slug: activeSlugRef.current }),
          id: msg.id,
          at: msg.timestamp,
          on,
        }),
      });
      const data = await res.json();
      if (!data?.success) throw new Error(data?.error || "favorite failed");
      if (on) showToast("已收藏", "success", { label: "查看", onClick: onShowFavorites });
      else showToast("已取消收藏");
    } catch {
      apply(msg.favoritedAt);
      showToast(on ? "没收藏成功，请再试一次" : "没取消成功，请再试一次", "error");
    }
  };

  return { toggleFavorite };
}
