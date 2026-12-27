"use client";

import { PERSONA_MODES } from "@/lib/grok/persona-modes";
import type { PersonaMode } from "@/lib/storage/types";
import LineIcon from "./LineIcon";

/** 重新生成最后一轮：保持现在的语气，或换一种 */
export default function RegeneratePanel({
  currentMode,
  losesFavorite,
  isGroup = false,
  onPick,
  onClose,
}: {
  currentMode: PersonaMode;
  /** 这一轮里有收藏过的回复，会一起被换掉 */
  losesFavorite: boolean;
  /** 群聊：每个人用自己的语气说话，不能挑 */
  isGroup?: boolean;
  onPick: (mode: PersonaMode) => void;
  onClose: () => void;
}) {
  const modes = Object.values(PERSONA_MODES).filter((m) => !isGroup || m.id === currentMode).sort(
    (a, b) => Number(b.id === currentMode) - Number(a.id === currentMode)
  );
  return (
    <div
      role="group"
      aria-label="重新生成"
      className="mt-2 w-full max-w-[420px] rounded-[16px] border border-[var(--border-hairline)] bg-[var(--surface-card)] shadow-[0_6px_24px_-4px_rgba(0,0,0,0.08)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_12px_32px_-4px_rgba(0,0,0,0.45)] p-3.5 space-y-2.5 text-xs animate-fade-in"
    >
      <div className="flex items-center justify-between">
        <span className="font-medium tracking-[-0.01em] text-[var(--text-primary)]">{isGroup ? "让大家重新接这句话" : "换一种说法"}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="w-6 h-6 pointer-coarse:w-9 pointer-coarse:h-9 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-interactive focus-ring cursor-pointer"
        >
          ✕
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {modes.map((mode) => (
          <button
            key={mode.id}
            type="button"
            autoFocus={mode.id === currentMode}
            onClick={() => onPick(mode.id)}
            title={isGroup ? undefined : mode.description}
            className="inline-flex items-center gap-1.5 h-8 pointer-coarse:h-10 px-3 rounded-full bg-[var(--surface-panel)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-interactive focus-ring cursor-pointer"
          >
            <LineIcon name={mode.icon} size={12} />
            {isGroup ? "重新生成这一轮" : mode.id === currentMode ? "还用现在的语气" : mode.shortLabel}
          </button>
        ))}
      </div>
      <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
        新回复会换掉这一轮{losesFavorite ? "，包括你收藏的那条" : ""}；没生成成功时，原来的回复还在。{isGroup ? "接话的人可能和刚才不一样" : "换了语气，之后也会用它"}
      </p>
    </div>
  );
}
