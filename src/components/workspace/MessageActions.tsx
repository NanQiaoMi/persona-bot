"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import LineIcon from "./LineIcon";

const BUTTON =
  "w-6 h-6 pointer-coarse:w-10 pointer-coarse:h-10 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] active:scale-[0.94] transition-interactive focus-ring cursor-pointer";
const IDLE = "text-[var(--text-muted)] hover:text-[var(--text-primary)]";
const ACTIVE = "text-[var(--accent-teal)]";

/** 没有鼠标悬停的设备（手机、平板）或窄窗口：点一下气泡来显示操作 */
export function tapRevealsActions(e: MouseEvent<HTMLElement>): boolean {
  // 点的是气泡里的链接、按钮，或者正在选字：不算
  if ((e.target as HTMLElement).closest("a,button,input")) return false;
  if (window.getSelection()?.toString()) return false;
  return window.matchMedia("(hover: none), (max-width: 639px)").matches;
}

function ActionButton({
  label,
  active,
  expanded,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  expanded?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      className={`${BUTTON} ${active ? ACTIVE : IDLE}`}
    >
      {children}
    </button>
  );
}

function Icon({ d, filled }: { d: string; filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="w-[11.5px] h-[11.5px] pointer-coarse:w-4 pointer-coarse:h-4"
    >
      <path d={d} />
    </svg>
  );
}

interface MessageActionsProps {
  /** 要复制的文字；空的就不显示复制 */
  copyText: string;
  /** 一直显示（触屏点开了，或下面正开着面板） */
  open: boolean;
  onQuote?: () => void;
  onCorrect?: () => void;
  correcting?: boolean;
  onRegenerate?: () => void;
  regenerating?: boolean;
  /** 改了重发：只有你说的最后一句有 */
  onEdit?: () => void;
  editing?: boolean;
  favorited?: boolean;
  onToggleFavorite?: () => void;
  /** 没有气泡可以点的消息（只有图片）：触屏上一直显示 */
  touchVisible?: boolean;
  /** 朗读这条：只有 TA 说的话有 */
  onSpeak?: () => void;
  speaking?: boolean;
  /** 收藏标记靠哪边：贴着气泡的那边 */
  markSide?: "left" | "right";
  className?: string;
}

const STAR = "M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z";

/** 气泡旁的操作：鼠标悬停、键盘聚焦或触屏点一下气泡时出现。外层需要有 group/msg */
export default function MessageActions({
  copyText,
  open,
  onQuote,
  onCorrect,
  correcting,
  onRegenerate,
  regenerating,
  onEdit,
  editing,
  favorited = false,
  onToggleFavorite,
  touchVisible = false,
  onSpeak,
  speaking = false,
  markSide = "left",
  className = "",
}: MessageActionsProps) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyText.trim());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 浏览器不允许写剪贴板时不提示
    }
  };

  return (
    <div className={`relative shrink-0 mb-0.5 ${open || favorited || touchVisible ? "" : "max-sm:hidden"} ${className}`}>
      {favorited && !open && (
        <span
          role="img"
          aria-label="已收藏"
          className={`block p-1.5 text-[var(--accent-teal)] sm:absolute sm:bottom-0 ${
            markSide === "right" ? "sm:right-0" : "sm:left-0"
          } group-hover/msg:opacity-0 ${touchVisible ? "pointer-coarse:hidden" : ""}`}
        >
          <Icon d={STAR} filled />
        </span>
      )}
      <div
        className={`relative inline-flex items-center gap-0.5 p-0.5 rounded-full bg-[var(--surface-card)]/90 backdrop-blur-md border border-[var(--border-hairline)] shadow-[0_1px_4px_rgba(0,0,0,0.04)] dark:shadow-[0_2px_8px_rgba(0,0,0,0.28)] transition-all duration-150 ${
          open
            ? "opacity-100"
            : `${
                touchVisible
                  ? "pointer-coarse:opacity-100 pointer-coarse:translate-y-0 pointer-coarse:pointer-events-auto"
                  : "max-sm:hidden"
              } opacity-0 translate-y-0.5 pointer-events-none group-hover/msg:opacity-100 group-hover/msg:translate-y-0 group-hover/msg:pointer-events-auto focus-within:opacity-100 focus-within:translate-y-0 focus-within:pointer-events-auto`
        }`}
      >
      {copyText.trim() && (
        <ActionButton label={copied ? "已复制" : "复制"} active={copied} onClick={() => void copy()}>
          <Icon
            d={
              copied
                ? "M5 13l4 4L19 7"
                : "M11 9h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"
            }
          />
        </ActionButton>
      )}
      {onQuote && (
        <ActionButton label="引用回复" onClick={onQuote}>
          <Icon d="M9 7L4 12l5 5M4 12h10a6 6 0 0 1 6 6v1" />
        </ActionButton>
      )}
      {onSpeak && (
        <ActionButton label={speaking ? "停止朗读" : "朗读"} active={speaking} onClick={onSpeak}>
          <Icon d={speaking ? "M7 7h10v10H7z" : "M4 10v4h3.5L12 18V6L7.5 10zM15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10"} />
        </ActionButton>
      )}
      {onEdit && (
        <ActionButton label="修改后重发" active={editing} expanded={editing} onClick={onEdit}>
          <Icon d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17zM14 8l3 3" />
        </ActionButton>
      )}
      {onToggleFavorite && (
        <ActionButton label={favorited ? "取消收藏" : "收藏"} active={favorited} onClick={onToggleFavorite}>
          <Icon d={STAR} filled={favorited} />
        </ActionButton>
      )}
      {onRegenerate && (
        <ActionButton label="重新生成" active={regenerating} expanded={regenerating} onClick={onRegenerate}>
          <Icon d="M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7" />
        </ActionButton>
      )}
      {onCorrect && (
        <ActionButton label="纠偏：这句不像 TA" active={correcting} expanded={correcting} onClick={onCorrect}>
          <LineIcon name="shield" size={11.5} strokeWidth={1.8} className="pointer-coarse:w-4 pointer-coarse:h-4" />
        </ActionButton>
      )}
      </div>
    </div>
  );
}
