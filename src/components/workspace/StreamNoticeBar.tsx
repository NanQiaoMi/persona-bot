"use client";

export interface StreamNotice {
  kind: "error" | "degraded";
  code?: string;
  message: string;
  retryable?: boolean;
}

/** 聊天出错 / 降级时浮在输入框上方的提示条 */
export default function StreamNoticeBar({
  notice,
  onRetry,
  onOpenSettings,
  onClose,
}: {
  notice: StreamNotice;
  onRetry?: () => void;
  onOpenSettings?: () => void;
  onClose: () => void;
}) {
  const buttonClass =
    "shrink-0 rounded-full px-3 py-1.5 text-[12px] font-medium transition-interactive focus-ring cursor-pointer";
  return (
    <div
      role="alert"
      className="absolute bottom-28 left-1/2 z-30 flex w-max max-w-[min(calc(100%-2rem),560px)] -translate-x-1/2 flex-wrap items-center justify-end gap-x-3 gap-y-2 rounded-2xl bg-[var(--surface-card)] px-4 py-2.5 text-[12.5px] shadow-[var(--popover-shadow)]"
    >
      <div className="flex min-w-0 flex-1 basis-[220px] items-start gap-2.5">
        <span
          aria-hidden="true"
          className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${
            notice.kind === "error" ? "bg-rose-500" : "bg-amber-500"
          }`}
        />
        <span className="leading-relaxed text-[var(--text-primary)] break-words min-w-0">{notice.message}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            className={`${buttonClass} bg-[var(--user-capsule)] text-[var(--user-capsule-text)] hover:opacity-90`}
          >
            去设置
          </button>
        )}
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className={`${buttonClass} border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]`}
          >
            重试
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭提示"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-ring cursor-pointer"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
