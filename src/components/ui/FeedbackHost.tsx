"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  EMPTY_FEEDBACK,
  dismissToast,
  getFeedbackState,
  settleConfirm,
  subscribeFeedback,
  type ConfirmOptions,
} from "@/lib/ui/feedback";

/** 全应用唯一的确认弹窗与轻提示，挂在根布局里 */
export default function FeedbackHost() {
  const { confirm, toast } = useSyncExternalStore(
    subscribeFeedback,
    getFeedbackState,
    () => EMPTY_FEEDBACK
  );

  return (
    <>
      {confirm && <ConfirmDialog key={confirm.id} {...confirm} />}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+16px)] z-[200] flex justify-center px-4"
      >
        {toast && (
          <div
            key={toast.id}
            className="flex max-w-full items-center gap-2 rounded-full bg-[var(--surface-card)] px-4 py-2 text-[12.5px] text-[var(--text-primary)] shadow-[var(--popover-shadow)] animate-fade-in motion-reduce:animate-none"
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                toast.kind === "error" ? "bg-rose-500" : "bg-[var(--accent-teal)]"
              }`}
            />
            {toast.text}
            {toast.action && (
              <button
                type="button"
                onClick={() => {
                  toast.action?.onClick();
                  dismissToast();
                }}
                className="pointer-events-auto -my-1 -mr-2 h-8 pointer-coarse:h-10 shrink-0 rounded-full px-3 font-semibold text-[var(--accent-teal)] hover:bg-[var(--bg-hover)] transition-interactive focus-ring cursor-pointer"
              >
                {toast.action.label}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function ConfirmDialog({
  title,
  description,
  confirmText = "确定",
  cancelText = "取消",
  danger = false,
}: ConfirmOptions) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // 原生 showModal：自带焦点圈定、背景不可操作，并且永远盖在其它弹层上面
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    (danger ? cancelRef : confirmRef).current?.focus();
    return () => {
      if (dialog?.open) dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [danger]);

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby="app-confirm-title"
      aria-describedby={description ? "app-confirm-desc" : undefined}
      onCancel={(e) => {
        e.preventDefault();
        settleConfirm(false);
      }}
      // 弹窗开着时，按键不再触发工作台的全局快捷键
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) settleConfirm(false);
      }}
      className="m-auto w-[min(calc(100vw-2rem),360px)] rounded-[20px] bg-[var(--surface-card)] p-0 text-[var(--text-primary)] shadow-[var(--popover-shadow)] backdrop:bg-[var(--surface-overlay)] backdrop:backdrop-blur-[2px]"
    >
      <div className="px-5 pb-4 pt-5">
        <h2 id="app-confirm-title" className="text-[15px] font-semibold tracking-[-0.015em] break-words">
          {title}
        </h2>
        {description && (
          <p id="app-confirm-desc" className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--text-secondary)] break-words">
            {description}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            onClick={() => settleConfirm(false)}
            className="h-9 rounded-full border border-[var(--border-strong)] px-4 text-[12.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-interactive focus-ring cursor-pointer"
          >
            {cancelText}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={() => settleConfirm(true)}
            className={`h-9 rounded-full px-4 text-[12.5px] font-medium transition-interactive focus-ring cursor-pointer hover:opacity-90 ${
              danger
                ? "bg-rose-600 text-white"
                : "bg-[var(--user-capsule)] text-[var(--user-capsule-text)]"
            }`}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </dialog>
  );
}
