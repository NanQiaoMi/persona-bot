"use client";

import { useCallback, useEffect, useState } from "react";
import MediaCompactSection from "./MediaCompactSection";
import type { MediaUsage, TrashedMediaInfo } from "@/lib/media/media-cleanup";
import { thumbUrl } from "@/lib/media/thumb-url";
import { confirmDialog, showToast } from "@/lib/ui/feedback";

export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

const sumBytes = (files: Array<{ bytes: number }>) => files.reduce((sum, f) => sum + f.bytes, 0);

export const buttonClass =
  "px-3.5 py-2 rounded-full border border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 disabled:cursor-default transition-interactive focus-ring cursor-pointer";

/** 设置里的「图片占用与清理」：先看清单，确认后移入回收目录，7 天内可恢复 */
export default function MediaCleanupPanel() {
  const [usage, setUsage] = useState<MediaUsage | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"none" | "candidates" | "trash" | "originals">("none");
  // 记「不清理的」而不是「要清理的」：默认全选
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  const load = useCallback(
    () =>
      fetch("/api/media/cleanup", { cache: "no-store" })
        .then((res) => res.json())
        .then((data) => {
          if (data.success) setUsage(data.usage);
          else setError(data.error || "统计失败");
        })
        .catch(() => setError("统计失败，请稍后重试")),
    []
  );
  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (action: "trash" | "restore" | "restore-originals", names: string[]) => {
    setBusy(true);
    try {
      const res = await fetch("/api/media/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, names }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error);
      setUsage(data.usage);
      showToast(
        action === "trash"
          ? `已移入回收目录 ${data.done.length} 张`
          : `已恢复 ${data.done.length} 张`
      );
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "操作失败，请稍后重试", "error");
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="text-[var(--text-secondary)]">{error}</p>;
  if (!usage) return <p className="text-[var(--text-muted)]">正在统计…</p>;

  const { total, candidates } = usage;
  const trash = usage.trash.filter((f) => !f.original);
  const originals = usage.trash.filter((f) => f.original);
  const selected = candidates.filter((f) => !excluded.has(f.name));

  const handleTrash = async () => {
    const ok = await confirmDialog({
      title: `清理 ${selected.length} 张图片？`,
      description: `共 ${formatSize(sumBytes(selected))}。会先移入回收目录，7 天内可以恢复，到期自动彻底删除。`,
      confirmText: "移入回收目录",
      danger: true,
    });
    if (ok) await submit("trash", selected.map((f) => f.name));
  };

  const handleRestoreAll = async (files: TrashedMediaInfo[]) => {
    const ok = await confirmDialog({
      title: `换回 ${files.length} 张原图？`,
      description: `会多占用空间，之后还可以再压缩。`,
      confirmText: "换回原图",
    });
    if (ok) await submit("restore-originals", files.map((f) => f.name));
  };

  return (
    <div className="space-y-3">
      <p className="text-[var(--text-secondary)] leading-relaxed">
        现有图片 {total.count} 张，占用 {formatSize(total.bytes)}。
        {candidates.length > 0
          ? `其中 ${candidates.length} 张（${formatSize(sumBytes(candidates))}）已经没有任何聊天、朋友圈、头像、场景资产或快照在用。`
          : "没有可清理的图片。"}
      </p>
      <div className="flex flex-wrap gap-2">
        {candidates.length > 0 && (
          <button
            type="button"
            aria-expanded={view === "candidates"}
            onClick={() => setView(view === "candidates" ? "none" : "candidates")}
            className={buttonClass}
          >
            {view === "candidates" ? "收起清单" : "查看可清理的图片"}
          </button>
        )}
        {trash.length > 0 && (
          <button
            type="button"
            aria-expanded={view === "trash"}
            onClick={() => setView(view === "trash" ? "none" : "trash")}
            className={buttonClass}
          >
            {view === "trash" ? "收起回收目录" : `回收目录（${trash.length} 张，${formatSize(sumBytes(trash))}）`}
          </button>
        )}
        {originals.length > 0 && (
          <button
            type="button"
            aria-expanded={view === "originals"}
            onClick={() => setView(view === "originals" ? "none" : "originals")}
            className={buttonClass}
          >
            {view === "originals" ? "收起原图" : `压缩前的原图（${originals.length} 张，${formatSize(sumBytes(originals))}）`}
          </button>
        )}
      </div>

      {view === "candidates" && candidates.length > 0 && (
        <div className="space-y-3">
          <p className="text-[var(--text-muted)]">点图片可以取消选择。想留的图也可以先在这里看一眼。</p>
          <ul className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5 p-0.5">
            {candidates.map((file) => {
              const checked = !excluded.has(file.name);
              return (
                <li key={file.name}>
                  <label className="relative block aspect-square cursor-pointer overflow-hidden rounded-xl bg-[var(--bg-tertiary)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--focus-ring-color)]">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setExcluded((prev) => {
                          const next = new Set(prev);
                          if (!next.delete(file.name)) next.add(file.name);
                          return next;
                        })
                      }
                      aria-label={`清理 ${file.name}`}
                      className="absolute left-1.5 top-1.5 z-10 h-4 w-4 accent-[var(--accent-teal)]"
                    />
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={thumbUrl(`/api/media/${file.name}`)}
                      alt=""
                      loading="lazy"
                      className={`h-full w-full object-cover ${checked ? "" : "opacity-35"}`}
                    />
                    <span className="absolute bottom-1 right-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] text-white tabular-nums">
                      {formatSize(file.bytes)}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            disabled={busy || selected.length === 0}
            onClick={() => void handleTrash()}
            className={buttonClass}
          >
            {busy ? "处理中…" : `清理选中的 ${selected.length} 张（${formatSize(sumBytes(selected))}）`}
          </button>
        </div>
      )}

      {view === "trash" && trash.length > 0 && (
        <TrashGrid files={trash} busy={busy} verb="恢复" onPick={(name) => void submit("restore", [name])} onAll={() => void submit("restore", trash.map((f) => f.name))} />
      )}
      {view === "originals" && originals.length > 0 && (
        <TrashGrid files={originals} busy={busy} verb="换回" onPick={(name) => void submit("restore-originals", [name])} onAll={() => void handleRestoreAll(originals)} />
      )}

      <MediaCompactSection onChanged={load} />
    </div>
  );
}

function TrashGrid({ files, busy, verb, onPick, onAll }: {
  files: TrashedMediaInfo[];
  busy: boolean;
  verb: string;
  onPick: (name: string) => void;
  onAll: () => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-[var(--text-muted)]">
        到期自动彻底删除，最早一批在 {new Date(files[0].deleteAt).toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}。点图片可单张{verb}。
      </p>
      <ul className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5 p-0.5">
        {files.map((file) => (
          <li key={`${file.deleteAt}-${file.name}`}>
            <button
              type="button"
              disabled={busy}
              onClick={() => onPick(file.name)}
              aria-label={`${verb} ${file.name}`}
              className="relative block aspect-square w-full cursor-pointer overflow-hidden rounded-xl bg-[var(--bg-tertiary)] focus-ring disabled:opacity-50"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thumbUrl(`/api/media/${file.name}`)} alt="" loading="lazy" className="h-full w-full object-cover" />
              <span className="absolute bottom-1 right-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                {verb}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" disabled={busy} onClick={onAll} className={buttonClass}>
        {busy ? "处理中…" : `全部${verb}`}
      </button>
    </div>
  );
}
