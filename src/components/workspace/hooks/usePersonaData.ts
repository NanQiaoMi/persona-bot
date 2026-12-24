import { useCallback, useMemo, useRef, useState } from "react";
import type { ConversationMessage, PersonaRecord, PersonaSummary } from "@/lib/storage/types";
import { resolveDisplayPersona } from "@/lib/persona/display-persona";
import { channelKey } from "@/lib/chat/switch-sync";
import type { ChatChannel } from "./useChatChannel";
import type { useMomentUpdates } from "./useMomentUpdates";

/** 角色列表与完整资料：加载、保存、纠正与成长提示 */
export function usePersonaData(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof useMomentUpdates>, "checkMomentsUpdate">
) {
  const {
    activeSlug,
    activeSlugRef,
    setActiveMode,
    activeGroupIdRef,
    applyServerMessages,
    loadedChannelSlugRef,
    setMessages,
    displayMessages,
  } = channel;
  const { checkMomentsUpdate } = deps;
  const [personas, setPersonas] = useState<PersonaSummary[]>([]);
  // 按角色存完整资料：显示时只取当前选中的那个，切换瞬间不会残留上一个角色的名字；
  // 看过的角色再切回来时也能立刻显示，后台刷新后再覆盖
  const [personaBySlug, setPersonaBySlug] = useState<Record<string, PersonaRecord>>({});
  const activePersona: PersonaRecord | null = personaBySlug[activeSlug] ?? null;
  const storePersona = useCallback((persona: PersonaRecord) => {
    setPersonaBySlug((prev) => ({ ...prev, [persona.slug]: persona }));
  }, []);
  // 聊天区显示用：还没加载过完整资料时，先用左侧列表里的名字/头像顶上（只读，不可拿去保存）
  const displayPersona = useMemo(
    () => resolveDisplayPersona(activeSlug, personaBySlug, personas),
    [activeSlug, personaBySlug, personas]
  );
  const [growthNoticeBySlug, setGrowthNoticeBySlug] = useState<
    Record<string, string | null>
  >({});
  const prevProfileMetaRef = useRef<
    Record<string, { tags: string[]; appearanceAnchor?: string }>
  >({});
  const detailLoadIdRef = useRef(0);

  const loadPersonaList = useCallback(async () => {
    try {
      const res = await fetch("/api/personas");
      const data = await res.json();
      if (data.success && Array.isArray(data.personas)) {
        setPersonas(data.personas);
      }
    } catch (err) {
      console.error("Failed to load personas:", err);
    }
  }, []);

  const loadActivePersonaDetail = useCallback(async (slug: string) => {
    const myLoadId = ++detailLoadIdRef.current;
    try {
      const [pRes, cRes] = await Promise.all([
        fetch(`/api/personas/${encodeURIComponent(slug)}`, { cache: "no-store" }),
        fetch(`/api/conversations?slug=${encodeURIComponent(slug)}&limit=100`, { cache: "no-store" }),
      ]);
      const pData = await pRes.json();
      const cData = await cRes.json();
      if (detailLoadIdRef.current !== myLoadId || activeSlugRef.current !== slug) {
        return;
      }

      if (pData.success && pData.persona) {
        const nextPersona = pData.persona as PersonaRecord;
        const prevMeta = prevProfileMetaRef.current[slug];
        const nextTags = nextPersona.profile.personalityTags || [];
        const nextAnchor = nextPersona.profile.appearanceAnchor;
        if (prevMeta) {
          const addedTags = nextTags.filter((t) => !prevMeta.tags.includes(t));
          const anchorAutoChanged =
            Boolean(nextAnchor) &&
            nextAnchor !== prevMeta.appearanceAnchor &&
            !nextPersona.profile.appearanceAnchorLocked;
          const parts: string[] = [];
          if (addedTags.length > 0) {
            parts.push(`新增性格标签「${addedTags.join("、")}」`);
          }
          if (anchorAutoChanged) {
            parts.push("已同步更新外貌与画风锚点");
          }
          if (parts.length > 0) {
            setGrowthNoticeBySlug((prev) => ({
              ...prev,
              [slug]: parts.join("；"),
            }));
          }
        }
        prevProfileMetaRef.current[slug] = {
          tags: nextTags,
          appearanceAnchor: nextAnchor,
        };
        storePersona(nextPersona);
        setActiveMode(nextPersona.defaultMode || "authentic");
      }
      if (activeGroupIdRef.current) {
        // 群聊里只刷新主 bot 资料，消息列表由群聊自己管理
      } else if (cData.success && Array.isArray(cData.messages)) {
        applyServerMessages(channelKey({ slug }), cData.messages as ConversationMessage[], true);
        loadedChannelSlugRef.current = slug;
      } else {
        applyServerMessages(channelKey({ slug }), [], true);
        loadedChannelSlugRef.current = slug;
      }
      void checkMomentsUpdate(slug, { markUnreadIfChanged: false });
    } catch (err) {
      console.error("Failed to load active persona:", err);
      // 拉取失败时列表是空的（不会带上别人的消息），允许继续发送，避免一直卡住
      if (activeSlugRef.current === slug) {
        setMessages([]);
        loadedChannelSlugRef.current = slug;
      }
    }
  }, [
    activeGroupIdRef,
    activeSlugRef,
    applyServerMessages,
    checkMomentsUpdate,
    loadedChannelSlugRef,
    setActiveMode,
    setMessages,
    storePersona,
  ]);

  const handleTriggerProactive = async (hoursIdle?: number) => {
    try {
      const res = await fetch("/api/chat/proactive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: activeSlug,
          hoursSinceLastChat: hoursIdle,
          persist: true,
        }),
      });
      const data = await res.json();
      if (data.success) {
        await loadActivePersonaDetail(activeSlug);
        await loadPersonaList();
      }
    } catch (err) {
      console.error("Failed to trigger proactive message:", err);
    }
  };

  const handleSavePersonaPatch = async (patch: Partial<PersonaRecord>) => {
    try {
      const res = await fetch(
        `/api/personas/${encodeURIComponent(activeSlug)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        }
      );
      const data = await res.json();
      if (data.success && data.persona) {
        storePersona(data.persona);
        await loadPersonaList();
      }
    } catch (err) {
      console.error("Failed to update persona:", err);
    }
  };

  const handleAddCorrection = async (
    reason: string,
    category = "style",
    botResponse = "",
    userInput = ""
  ) => {
    try {
      const res = await fetch(
        `/api/personas/${encodeURIComponent(activeSlug)}/correct`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            correction: reason,
            category,
            botResponse,
            userInput,
          }),
        }
      );
      const data = await res.json();
      if (data.success && data.persona) {
        storePersona(data.persona);
      }
    } catch (err) {
      console.error("Failed to add correction:", err);
    }
  };

  const handleQuickCorrect = async (msgIndex: number, reason: string) => {
    const targetMsg = displayMessages[msgIndex];
    const prevUserMsg = msgIndex > 0 ? displayMessages[msgIndex - 1] : undefined;
    await handleAddCorrection(
      reason,
      "style",
      targetMsg?.content || "",
      prevUserMsg?.content || ""
    );
  };

  const handleRelayToMaster = async (msg: ConversationMessage) => {
    try {
      await fetch("/api/chat/relay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromSlug: activeSlug,
          content: msg.content,
        }),
      });
      await loadPersonaList();
    } catch (err) {
      console.error("Failed to relay message to master-bot:", err);
    }
  };

  return {
    loadActivePersonaDetail,
    loadPersonaList,
    setPersonaBySlug,
    activePersona,
    personas,
    displayPersona,
    storePersona,
    handleSavePersonaPatch,
    handleAddCorrection,
    handleTriggerProactive,
    setGrowthNoticeBySlug,
    handleQuickCorrect,
    handleRelayToMaster,
    growthNoticeBySlug,
  };
}
