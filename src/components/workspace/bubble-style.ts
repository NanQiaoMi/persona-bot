import type { CSSProperties } from "react";

/**
 * 把角色主题色挂到 AI 气泡上，由 globals.css 的 .bubble-ai-surface 混进底色，
 * 让每个角色说话的气泡带一点自己的身份色。
 */
export function bubbleTintStyle(color?: string): CSSProperties | undefined {
  if (!color) return undefined;
  return { "--bubble-tint": color } as CSSProperties;
}
