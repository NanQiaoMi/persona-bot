"use client";

import { useState } from "react";

/** 改你说的最后一句，再发一次 */
export default function EditMessagePanel({
  savedText,
  onTextChange,
  original,
  losesFavorite,
  canResend,
  onSubmit,
  onClose,
}: {
  /** 上次没改完、没发成功时，接着改那一版；没有就从原话改起 */
  savedText: () => string | null;
  onTextChange: (text: string) => void;
  original: string;
  /** 这一轮里有收藏过的回复，会一起被换掉 */
  losesFavorite: boolean;
  /** TA 正在说话时先不能发，字可以接着改 */
  canResend: boolean;
  onSubmit: (text: string) => void;
  onClose: () => void;
}) {
  const [saved] = useState(savedText);
  const [text, setText] = useState(saved ?? original);
  const ready = canResend && Boolean(text.trim()) && text.trim() !== original.trim();
  const submit = () => {
    if (ready) onSubmit(text.trim());
  };
  return (
    <div
      role="group"
      aria-label="修改后重发"
      className="mt-2 w-full max-w-[460px] rounded-[16px] border border-[var(--border-hairline)] bg-[var(--surface-card)] shadow-[0_6px_24px_-4px_rgba(0,0,0,0.08)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_12px_32px_-4px_rgba(0,0,0,0.45)] p-3 space-y-2.5 animate-fade-in"
    >
      <textarea
        // 接着上次改的不抢光标：会打断打开聊天时滚到底，反而看不到这个框
        autoFocus={saved === null}
        value={text}
        rows={Math.min(8, Math.max(2, text.split("\n").length))}
        aria-label="修改这句话"
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        onChange={(e) => {
          setText(e.target.value);
          onTextChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          submit();
        }}
        className="block w-full resize-none rounded-xl bg-[var(--surface-panel)] border border-[var(--border-hairline)] focus:border-[var(--border-strong)] focus:outline-none px-3 py-2 text-[16px] sm:text-[14px] leading-[1.6] text-[var(--text-primary)]"
      />
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
          {canResend
            ? `新回复出来后，才换掉原话和旧回复${losesFavorite ? "，包括你收藏的那条回复" : ""}`
            : "等这轮说完就能重发，可以先接着改"}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="h-8 pointer-coarse:h-10 px-3 shrink-0 rounded-full text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-interactive focus-ring cursor-pointer"
        >
          取消
        </button>
        <button
          type="button"
          disabled={!ready}
          onClick={submit}
          className="h-8 pointer-coarse:h-10 px-3.5 shrink-0 rounded-full bg-[var(--accent-teal)] hover:brightness-105 disabled:opacity-40 text-[12px] font-medium text-white transition-interactive focus-ring cursor-pointer disabled:cursor-default"
        >
          重发
        </button>
      </div>
    </div>
  );
}
