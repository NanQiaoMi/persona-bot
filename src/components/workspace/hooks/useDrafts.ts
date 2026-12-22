import { useCallback, useEffect, useMemo, useState } from "react";
import { type DraftMap, draftKey, readDrafts, writeDraft } from "@/lib/chat/drafts";
import type { ChatChannel } from "./useChatChannel";

/** 每个聊天各自的输入草稿，存在本机浏览器 */
export function useDrafts(channel: ChatChannel) {
  const { activeSlug, activeGroupId } = channel;
  const [drafts, setDrafts] = useState<DraftMap>({});
  const currentDraftKey = draftKey({ slug: activeSlug, groupId: activeGroupId });
  const input = drafts[currentDraftKey] || "";
  // 挂载后再读本机草稿，避免与服务端渲染的内容不一致；期间已经打的字优先
  useEffect(() => {
    queueMicrotask(() => setDrafts((prev) => ({ ...readDrafts(), ...prev })));
  }, []);
  // 侧栏只显示「其它会话」的草稿：当前会话打字时这份数据不变，侧栏就不用跟着重画
  const otherDraftsKey = JSON.stringify(
    Object.entries(drafts).filter(([key, text]) => key !== currentDraftKey && text.trim())
  );
  const sidebarDrafts = useMemo<DraftMap>(
    () => Object.fromEntries(JSON.parse(otherDraftsKey) as [string, string][]),
    [otherDraftsKey]
  );
  const setDraft = useCallback((key: string, val: string) => {
    setDrafts((prev) => ({ ...prev, [key]: val }));
    writeDraft(key, val);
  }, []);
  const setInput = useCallback(
    (val: string) => setDraft(currentDraftKey, val),
    [currentDraftKey, setDraft]
  );

  return { input, setDraft, setInput, sidebarDrafts, currentDraftKey };
}
