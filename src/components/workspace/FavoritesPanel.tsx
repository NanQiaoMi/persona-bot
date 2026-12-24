"use client";

import { useEffect, useRef, useState } from "react";
import type { FavoriteItem } from "@/lib/chat/favorites";

const PILL =
  "h-8 pointer-coarse:h-10 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)]/90 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-interactive focus-ring cursor-pointer whitespace-nowrap inline-flex items-center";

function formatDay(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleString("zh-CN", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** 所有聊天里收藏的消息；点一条回到原处 */
export default function FavoritesPanel({
  onOpen,
  onRemoved,
  onClose,
}: {
  onOpen: (item: FavoriteItem) => void;
  /** 取消收藏后，让正开着的聊天跟着更新 */
  onRemoved: (item: FavoriteItem) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<FavoriteItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    fetch("/api/favorites", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (ignore) return;
        if (!data?.success) throw new Error("load failed");
        setItems(data.items);
      })
      .catch(() => {
        if (!ignore) setError("收藏没加载出来，关掉再打开试试");
      });
    return () => {
      ignore = true;
    };
  }, []);

  const remove = async (item: FavoriteItem) => {
    try {
      const res = await fetch("/api/favorites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...item.target, id: item.id, on: false }),
      });
      if (!(await res.json())?.success) throw new Error("remove failed");
      setItems((prev) => prev && prev.filter((i) => i !== item));
      setError(null);
      onRemoved(item);
    } catch {
      setError("没取消成功，请再试一次");
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="收藏的消息"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-transparent p-0 backdrop:bg-black/35 sm:m-auto sm:h-[min(720px,82dvh)] sm:w-[620px]"
    >
      <div className="flex h-full flex-col overflow-hidden bg-[var(--surface-card)] text-[var(--text-primary)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:rounded-[22px] sm:border sm:border-[var(--border-hairline)]">
        <div className="flex items-center gap-2 px-4 pt-4 pb-3">
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-[-0.015em]">
            收藏{items && items.length > 0 ? ` · ${items.length} 条` : ""}
          </h2>
          <button type="button" className={PILL} onClick={onClose}>
            关闭
          </button>
        </div>
        {error && (
          <p role="alert" className="px-5 pb-2 text-[12.5px] text-rose-500">
            {error}
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          {!items && !error && (
            <p className="px-3 py-10 text-center text-[13px] text-[var(--text-muted)]">正在加载…</p>
          )}
          {items?.length === 0 && (
            <p className="px-3 py-10 text-center text-[13px] text-[var(--text-muted)]">
              还没有收藏。点消息旁边的星标，就会出现在这里
            </p>
          )}
          {items?.map((item) => (
            <div
              key={`${JSON.stringify(item.target)}-${item.id}`}
              className="flex items-start gap-2 rounded-[14px] px-1 hover:bg-[var(--bg-hover)] transition-colors"
            >
              <button
                type="button"
                onClick={() => onOpen(item)}
                className="min-w-0 flex-1 rounded-[14px] px-2 py-2.5 text-left focus-ring cursor-pointer"
              >
                <span className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-[var(--text-muted)]">
                  <span className="font-semibold text-[var(--text-secondary)]">{item.speaker}</span>
                  {item.speaker !== item.chatTitle && <span>{item.chatTitle}</span>}
                  <span className="tabular-nums">{formatDay(item.timestamp)}</span>
                </span>
                <span className="mt-0.5 block text-[13.5px] leading-relaxed break-words">{item.snippet}</span>
              </button>
              <button type="button" className={`${PILL} mt-2.5 shrink-0`} onClick={() => void remove(item)}>
                取消收藏
              </button>
            </div>
          ))}
        </div>
        <p className="border-t border-[var(--border-hairline)] px-4 py-3 text-[11.5px] text-[var(--text-muted)]">
          清空聊天时，里面的收藏也会一起收起；恢复聊天后还在
        </p>
      </div>
    </dialog>
  );
}
