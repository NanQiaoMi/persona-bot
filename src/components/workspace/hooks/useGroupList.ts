import { useCallback, useEffect, useRef, useState } from "react";
import type { GroupChat } from "@/lib/storage/types";
import { PERSONAS_CHANGED_EVENT } from "../BotCreatedCardView";
import type { ChatChannel } from "./useChatChannel";
import type { usePersonaData } from "./usePersonaData";

/** 群聊列表、每个群看到哪了，以及没在看的群的定时补聊 */
export function useGroupList(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof usePersonaData>, "loadPersonaList">
) {
  const { activeGroupId, activeGroupIdRef, messages } = channel;
  const { loadPersonaList } = deps;
  const [groups, setGroups] = useState<GroupChat[]>([]);
  const activeGroup = activeGroupId
    ? groups.find((g) => g.id === activeGroupId) || null
    : null;

  // 每个群你看过的最后一条消息 id（存在本地浏览器，用来算侧栏未读）
  const groupSeenRef = useRef<Record<string, string>>({});
  const groupSeenLoadedRef = useRef(false);
  const saveGroupSeen = useCallback(() => {
    try {
      window.localStorage.setItem("personabot-group-seen", JSON.stringify(groupSeenRef.current));
    } catch {
      // 本地存储不可用时只是没有未读数
    }
  }, []);

  const loadGroups = useCallback(async () => {
    try {
      if (!groupSeenLoadedRef.current && typeof window !== "undefined") {
        groupSeenLoadedRef.current = true;
        try {
          groupSeenRef.current = JSON.parse(window.localStorage.getItem("personabot-group-seen") || "{}") || {};
        } catch {
          groupSeenRef.current = {};
        }
      }
      const res = await fetch(
        `/api/groups?seen=${encodeURIComponent(JSON.stringify(groupSeenRef.current))}`
      );
      const data = await res.json();
      if (data.success && Array.isArray(data.groups)) {
        // 第一次见到的群：以现在为起点开始计未读，不把历史消息都算成未读；
        // 还是空的群记成 ''，之后群友发的第一批消息就会显示未读（以前空群会一直漏掉）
        let changed = false;
        for (const g of data.groups as GroupChat[]) {
          if (typeof groupSeenRef.current[g.id] !== "string") {
            groupSeenRef.current[g.id] = g.lastMessageId || "";
            g.unreadCount = 0;
            changed = true;
          }
          if (g.id === activeGroupIdRef.current) g.unreadCount = 0;
        }
        if (changed) saveGroupSeen();
        setGroups(data.groups);
      }
    } catch (err) {
      console.error("Failed to load groups:", err);
    }
  }, [activeGroupIdRef, saveGroupSeen]);

  // 正在看的群：记下看到的最后一条（离开后新来的才算未读）
  useEffect(() => {
    if (!activeGroupId || messages.length === 0) return;
    const lastId = messages[messages.length - 1]?.id;
    if (lastId && groupSeenRef.current[activeGroupId] !== lastId) {
      groupSeenRef.current[activeGroupId] = lastId;
      saveGroupSeen();
    }
  }, [activeGroupId, messages, saveGroupSeen]);

  // 新 Bot 卡片上点了「撤销」：刷新角色列表和群列表
  useEffect(() => {
    const onChanged = () => {
      void loadPersonaList();
      void loadGroups();
    };
    window.addEventListener(PERSONAS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(PERSONAS_CHANGED_EVENT, onChanged);
  }, [loadPersonaList, loadGroups]);

  // 应用开着时，大约每 5 分钟给没在看的群补一下「你不在时」的聊天，侧栏据此显示未读
  const groupsRef = useRef<GroupChat[]>([]);
  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);
  useEffect(() => {
    let stopped = false;
    const sweep = async () => {
      if (stopped || (typeof document !== "undefined" && document.visibilityState !== "visible")) return;
      for (const g of groupsRef.current) {
        if (stopped || g.id === activeGroupIdRef.current) continue;
        try {
          const res = await fetch(`/api/groups/${encodeURIComponent(g.id)}/ambient`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode: "catchup" }),
          });
          await res.json().catch(() => null);
        } catch {
          // 忽略单个群的失败
        }
      }
      // 没有新补的聊天也刷新一下：别处（主 bot 建群、群里后台回复）带来的未读和预览也能跟上
      if (!stopped) void loadGroups();
    };
    const first = setTimeout(sweep, 20_000);
    const timer = setInterval(sweep, 5 * 60_000);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [activeGroupIdRef, loadGroups]);

  return { loadGroups, groupSeenRef, groups, activeGroup };
}
