"use client";

import { useId, useMemo } from "react";
import { buildAppMarkSvg } from "@/lib/brand/app-mark";

interface AppMarkProps {
  /** 边长（px） */
  size?: number;
  className?: string;
}

/**
 * 应用标志「角色风车」。主 bot 用 --text-primary 着色，跟随页面的 data-theme 深浅色切换；
 * 留白和眼睛都是镂空的，放在任何底色上都成立。
 */
export default function AppMark({ size = 40, className }: AppMarkProps) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const svg = useMemo(
    () => buildAppMarkSvg({ size, idPrefix: `pb-${id}`, hubColor: "var(--text-primary)" }),
    [size, id]
  );
  return (
    <span
      role="img"
      aria-label="PersonaBot"
      className={className}
      style={{ display: "inline-block", width: size, height: size, lineHeight: 0 }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
