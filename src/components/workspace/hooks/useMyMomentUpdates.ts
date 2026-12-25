import { useEffect, useState } from "react";
import type { MomentUpdate } from "@/lib/persona/my-moments";
import { useStableCallback } from "@/lib/hooks/use-stable-callback";
import { showToast } from "@/lib/ui/feedback";

const POLL_MS = 60_000;

/** 页面开着时每分钟看一次：有没有角色到点来点赞、评论。返回的数字变了就该刷新列表 */
export function useMyMomentUpdates(panelOpen: boolean, onView: () => void): number {
  const [version, setVersion] = useState(0);
  const receive = useStableCallback((updates: MomentUpdate[]) => {
    setVersion((v) => v + 1);
    if (panelOpen) return;
    const first = updates.find((u) => u.kind === "comment") ?? updates[0];
    const what = first.kind === "comment" ? "评论了" : "赞了";
    showToast(
      `${first.name}${updates.length > 1 ? ` 等 ${updates.length} 个互动：` : " "}${what}你的朋友圈`,
      "success",
      { label: "看看", onClick: onView }
    );
  });

  useEffect(() => {
    let stopped = false;
    let busy = false;
    const check = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const data = await (await fetch("/api/my-moments/tick", { method: "POST" })).json();
        if (!stopped && Array.isArray(data?.updates) && data.updates.length > 0) receive(data.updates);
      } catch {
        // 服务暂时连不上，下次再看
      } finally {
        busy = false;
      }
    };
    const first = setTimeout(() => void check(), 5_000);
    const timer = setInterval(() => void check(), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [receive]);
  return version;
}
