import { useCallback, useRef, useState } from "react";
import type { ChatChannel } from "./useChatChannel";
import type { usePersonaData } from "./usePersonaData";

/** 把照片提炼成标准参考图 */
export function useReferencePortrait(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof usePersonaData>, "loadActivePersonaDetail">
) {
  const { activeSlugRef } = channel;
  const { loadActivePersonaDetail } = deps;
  const [refiningRefSlugs, setRefiningRefSlugs] = useState<
    Record<string, boolean>
  >({});
  const [refineRefNotice, setRefineRefNotice] = useState<
    Record<string, string | null>
  >({});
  const refiningRefSlugsRef = useRef<Record<string, boolean>>({});

  const handleRefineReferencePortrait = useCallback(
    async (
      targetSlug: string,
      options?: {
        sourceImageUrl?: string;
        expectedCurrentRef?: string;
        mode?: "auto" | "manual";
      }
    ) => {
      if (!targetSlug || refiningRefSlugsRef.current[targetSlug]) return;
      refiningRefSlugsRef.current[targetSlug] = true;
      setRefiningRefSlugs((prev) => ({ ...prev, [targetSlug]: true }));
      setRefineRefNotice((prev) => ({ ...prev, [targetSlug]: null }));

      try {
        const res = await fetch("/api/media/reference/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug: targetSlug,
            sourceImageUrl: options?.sourceImageUrl,
            expectedCurrentRef: options?.expectedCurrentRef,
            mode: options?.mode || "manual",
          }),
        });
        const data = await res.json();
        if (data?.success) {
          if (!data.skippedOverwrite) {
            if (activeSlugRef.current === targetSlug) {
              await loadActivePersonaDetail(targetSlug);
            }
            setRefineRefNotice((prev) => ({
              ...prev,
              [targetSlug]: data.appearanceAnchorUpdated
                ? "✓ 已更新标准棚拍参考图，并自动同步外貌与画风锚点"
                : "✓ 已更新为标准棚拍参考图",
            }));
          }
        } else {
          setRefineRefNotice((prev) => ({
            ...prev,
            [targetSlug]:
              data?.error ||
              "标准参考图提炼未成功，已暂用当前照片兜底，可随时重试",
          }));
        }
      } catch {
        setRefineRefNotice((prev) => ({
          ...prev,
          [targetSlug]: "标准参考图提炼未成功，已暂用当前照片兜底，可随时重试",
        }));
      } finally {
        refiningRefSlugsRef.current[targetSlug] = false;
        setRefiningRefSlugs((prev) => ({ ...prev, [targetSlug]: false }));
      }
    },
    [activeSlugRef, loadActivePersonaDetail]
  );

  return { handleRefineReferencePortrait, refiningRefSlugs, refineRefNotice };
}
