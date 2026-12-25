"use client";

import { useEffect, useRef, useState } from "react";
import type { AutoBackupInfo } from "@/lib/backup/auto-backup";
import type { BackupPreview, PreviewItem, RollbackInfo } from "@/lib/backup/backup";
import { DamagedFileList, fetchDamagedFiles } from "@/components/workspace/DataDamageNotice";
import type { DamagedFile } from "@/lib/storage/damaged-files";
import { confirmDialog } from "@/lib/ui/feedback";

interface Summary {
  personas: number;
  groups: number;
  media: { count: number; bytes: number };
}

const API = "/api/backup/restore";
const MY_MOMENTS = "my-moments.json";
const CHUNK_BYTES = 8 * 1024 * 1024;

const buttonClass =
  "inline-flex items-center px-3.5 py-2 rounded-full border border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 disabled:cursor-default transition-interactive focus-ring cursor-pointer";

const formatTime = (value: string | number) =>
  new Date(value).toLocaleString("zh-CN", { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });

async function call<T>(init?: RequestInit, query = ""): Promise<T> {
  const res = await fetch(`${API}${query}`, { cache: "no-store", ...init });
  const data = await res.json().catch(() => null);
  if (!data?.success) throw new Error(data?.error || "操作失败，请稍后重试");
  return data as T;
}

const post = <T,>(body: object) =>
  call<T>({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function describe(r: { personas: number; groups: number; media: number }): string {
  return [r.personas && `${r.personas} 个角色`, r.groups && `${r.groups} 个群`, r.media && `${r.media} 张图片`]
    .filter(Boolean)
    .join("、");
}

/** 从损坏提示点进来：用哪份自动备份，恢复哪些（exes/编号、groups/编号、settings） */
export interface RestoreRequest {
  backupId: string;
  items: string[];
}

function ItemList({
  title,
  prefix,
  items,
  picked,
  onPick,
}: {
  title: string;
  prefix: "exes" | "groups";
  items: PreviewItem[];
  picked: Set<string>;
  onPick: (key: string, on: boolean) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="font-medium text-[var(--text-primary)]">{title}</p>
      <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-3">
            <label className="flex min-w-0 cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={picked.has(`${prefix}/${item.id}`)}
                onChange={(e) => onPick(`${prefix}/${item.id}`, e.target.checked)}
                className="h-4 w-4 shrink-0 accent-[var(--accent-teal)]"
              />
              <span className="truncate">{item.name}</span>
            </label>
            <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
              {item.replaces
                ? `替换：${item.currentMessages} 条 → ${item.backupMessages} 条`
                : `新增：${item.backupMessages} 条`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 设置里的「备份与恢复」：下载整份备份；恢复前先核对并预览，换下的旧数据 7 天内可撤回 */
export default function BackupPanel({
  autoBackup,
  onAutoBackupChange,
  restoreRequest,
}: {
  autoBackup: boolean;
  onAutoBackupChange: (on: boolean) => void;
  restoreRequest?: RestoreRequest | null;
}) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [rollbacks, setRollbacks] = useState<RollbackInfo[]>([]);
  const [includeMedia, setIncludeMedia] = useState(true);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [auto, setAuto] = useState<{ list: AutoBackupInfo[]; error: string | null }>({ list: [], error: null });
  const [withSettings, setWithSettings] = useState(false);
  const [damaged, setDamaged] = useState<DamagedFile[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const requested = useRef(false);

  useEffect(() => {
    let active = true;
    fetchDamagedFiles()
      .then((files) => active && setDamaged(files))
      .catch(() => {});
    call<{ summary: Summary; rollbacks: RollbackInfo[]; auto: typeof auto }>()
      .then((data) => {
        if (!active) return;
        setSummary(data.summary);
        setRollbacks(data.rollbacks);
        setAuto(data.auto);
      })
      .catch((err: Error) => active && setError(err.message));
    return () => {
      active = false;
    };
  }, []);

  const run = async (label: string, task: () => Promise<void>) => {
    setError("");
    setStatus(label);
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "操作失败，请稍后重试");
    } finally {
      setStatus("");
    }
  };

  const discardPreview = () => {
    if (preview) void post({ action: "cancel", id: preview.id }).catch(() => {});
    setPreview(null);
  };

  /** only：只预先勾选这些；不传就全选 */
  const showPreview = (next: BackupPreview, only?: string[]) => {
    const all = [...next.personas.map((i) => `exes/${i.id}`), ...next.groups.map((i) => `groups/${i.id}`), ...(next.moments ? [MY_MOMENTS] : [])];
    setPicked(new Set(only ? all.filter((k) => only.includes(k)) : all));
    // 会清掉 Key 的设置默认不恢复，由你自己勾选
    setWithSettings(Boolean(next.settings && !next.settings.clearsKey && (!only || only.includes("settings"))));
    setPreview(next);
  };

  const pick = (key: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const handleFile = (file: File) =>
    run("正在读取备份…", async () => {
      discardPreview();
      let id = "";
      let offset = 0;
      do {
        const chunk = file.slice(offset, offset + CHUNK_BYTES);
        const query = `?offset=${offset}${id ? `&id=${id}` : ""}`;
        const res = await call<{ id: string; received: number }>({ method: "PUT", body: chunk }, query);
        id = res.id;
        offset = res.received;
        if (file.size > CHUNK_BYTES) setStatus(`正在读取备份… ${Math.round((offset / file.size) * 100)}%`);
      } while (offset < file.size);
      setStatus("正在核对备份…");
      const { preview: next } = await post<{ preview: BackupPreview }>({ action: "inspect", id });
      showPreview(next);
    });

  const handleAutoRestore = (id: string, items?: string[]) =>
    run("正在核对备份…", async () => {
      discardPreview();
      const { preview: next } = await post<{ preview: BackupPreview }>({ action: "inspect-auto", id });
      showPreview(next, items);
    });

  const handleAutoDelete = async (item: AutoBackupInfo) => {
    const ok = await confirmDialog({
      title: "删除这份自动备份？",
      description: `${formatTime(Number(item.id))} 的备份会彻底删除，不能找回。现在的角色和聊天不受影响。`,
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    await run("正在删除…", async () => {
      await post({ action: "delete-auto", id: item.id });
      setAuto((prev) => ({ ...prev, list: prev.list.filter((b) => b.id !== item.id) }));
    });
  };

  // 从损坏提示进来的，直接打开那份备份的预览
  useEffect(() => {
    if (!restoreRequest || requested.current) return;
    requested.current = true;
    void handleAutoRestore(restoreRequest.backupId, restoreRequest.items);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在打开时执行一次
  }, [restoreRequest]);

  useEffect(() => {
    if (preview) previewRef.current?.scrollIntoView({ block: "nearest" });
  }, [preview]);

  const handleApply = async () => {
    if (!preview) return;
    const replaced = [
      ...preview.personas.filter((i) => i.replaces && picked.has(`exes/${i.id}`)),
      ...preview.groups.filter((i) => i.replaces && picked.has(`groups/${i.id}`)),
    ].length;
    const replacesMoments = Boolean(preview.moments?.current) && picked.has(MY_MOMENTS);
    const ok = await confirmDialog({
      title: "用这份备份恢复？",
      description: `${replaced > 0 ? `会整个替换 ${replaced} 个已有的角色或群，包括聊天记录。` : "不会替换已有的角色或群。"}${replacesMoments ? "你现在的朋友圈也会被替换。" : ""}换下来的旧数据保留 7 天，可以撤回。`,
      confirmText: "恢复",
      danger: replaced > 0 || replacesMoments,
    });
    if (!ok) return;
    await run("正在恢复…", async () => {
      await post({ action: "apply", id: preview.id, settings: withSettings, items: [...picked] });
      // 页面上还是旧数据，整页重新加载
      window.location.reload();
    });
  };

  const handleUndo = async (item: RollbackInfo) => {
    const ok = await confirmDialog({
      title: item.reason === "restore" ? "撤回这次恢复？" : "重新换回这份数据？",
      description: "会换回那时的角色、群和聊天。现在这份也会保留 7 天，可以再换回来。",
      confirmText: "换回",
      danger: true,
    });
    if (!ok) return;
    await run("正在换回…", async () => {
      await post({ action: "undo", id: item.id });
      window.location.reload();
    });
  };

  const busy = status !== "";
  const mediaChanges = preview ? preview.media.added + preview.media.replaced : 0;
  const mediaMb = summary ? Math.max(1, Math.round(summary.media.bytes / 1024 / 1024)) : 0;

  return (
    <div className="space-y-3 text-[var(--text-secondary)] leading-relaxed">
      <p>
        把{summary ? ` ${summary.personas} 个角色、${summary.groups} 个群` : "全部角色、群"}
        和它们的聊天、记忆，连同设置存成一个文件。API Key、访问口令、已清空的聊天和导入时的原始聊天文件不在里面。
      </p>
      <p className="text-[var(--text-muted)]">备份文件没有加密，里面是完整的聊天内容，请放在只有你能看到的地方。</p>
      {damaged.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-[var(--border-strong)] p-4">
          <p className="font-medium text-[var(--text-primary)]">损坏的数据文件</p>
          <DamagedFileList files={damaged} />
        </div>
      )}
      {summary && summary.media.count > 0 && (
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={includeMedia}
            onChange={(e) => setIncludeMedia(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent-teal)]"
          />
          包含图片（{summary.media.count} 张，约 {mediaMb} MB）；不勾选也会带上你发的照片
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <a href={`/api/backup?media=${includeMedia ? 1 : 0}`} download className={buttonClass}>
          下载备份
        </a>
        <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className={buttonClass}>
          从备份恢复…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".gz,.tgz,application/gzip"
          aria-label="选择备份文件"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void handleFile(file);
          }}
        />
      </div>

      <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] p-4">
        <label className="flex cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            checked={autoBackup}
            onChange={(e) => onAutoBackupChange(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent-teal)]"
          />
          <span>
            <span className="block text-[var(--text-primary)]">每周自动备份</span>
            <span className="block text-[var(--text-muted)]">
              图片只含你发的照片，留最近 3 份，存在这台电脑上：能防误删和文件损坏，防不了硬盘坏掉。改完要点「保存配置」。
            </span>
          </span>
        </label>
        {auto.error && autoBackup && <p className="text-rose-600 dark:text-rose-400">{auto.error}</p>}
        {auto.list.length > 0 ? (
          <>
            <ul className="space-y-2">
              {auto.list.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="tabular-nums">
                    {formatTime(Number(b.id))}（{b.bytes < 1024 * 1024 ? `${Math.ceil(b.bytes / 1024)} KB` : `${(b.bytes / 1024 / 1024).toFixed(1)} MB`}）
                  </span>
                  <span className="flex gap-2">
                    <button type="button" disabled={busy} onClick={() => void handleAutoRestore(b.id)} className={buttonClass}>
                      恢复…
                    </button>
                    <button type="button" disabled={busy} onClick={() => void handleAutoDelete(b)} className={buttonClass}>
                      删除
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-[var(--text-muted)]">你删掉的角色、清空的聊天，仍会留在之前的自动备份里，直到那份备份被删除。</p>
          </>
        ) : (
          autoBackup && <p className="text-[var(--text-muted)]">还没有自动备份，应用运行一会儿后会做第一份。</p>
        )}
      </div>

      <p role="status" className={status ? "text-[var(--text-muted)]" : "sr-only"}>
        {status}
      </p>
      {error && (
        <p role="alert" className="text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}

      {preview && (
        <div ref={previewRef} className="space-y-3 rounded-2xl border border-[var(--border-strong)] p-4">
          <p className="font-medium text-[var(--text-primary)]">
            {preview.createdAt ? `${formatTime(preview.createdAt)} 的备份` : "备份内容"}
          </p>
          <ItemList title="角色与单聊" prefix="exes" items={preview.personas} picked={picked} onPick={pick} />
          <ItemList title="群聊" prefix="groups" items={preview.groups} picked={picked} onPick={pick} />
          {preview.moments && (
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={picked.has(MY_MOMENTS)}
                onChange={(e) => pick(MY_MOMENTS, e.target.checked)}
                className="h-4 w-4 shrink-0 accent-[var(--accent-teal)]"
              />
              <span className="flex-1">你发的朋友圈</span>
              <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                {preview.moments.current ? `替换：${preview.moments.current} 条 → ${preview.moments.backup} 条` : `新增：${preview.moments.backup} 条`}
              </span>
            </label>
          )}
          <p>
            {preview.includesMedia
              ? `图片：新增 ${preview.media.added} 张${preview.media.replaced ? `，替换 ${preview.media.replaced} 张` : ""}。`
              : `这份备份里的图片只有你发的照片${mediaChanges ? `（要放回 ${mediaChanges} 张）` : ""}；TA 发的图如果本机没有，会显示不出来。`}
            没勾选的，以及备份里没有的角色和群，都保持原样。
          </p>
          {preview.settings && (
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={withSettings}
                onChange={(e) => setWithSettings(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent-teal)]"
              />
              <span className="min-w-0 break-words">
                同时恢复设置（模型 {preview.settings.llmModel}，地址 {preview.settings.llmBaseUrl}）
                {preview.settings.clearsKey && "。服务地址和现在不同，恢复后需要重新填写 API Key"}
              </span>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || (picked.size === 0 && !withSettings && !preview.includesMedia && !mediaChanges)}
              onClick={() => void handleApply()}
              className={buttonClass}
            >
              恢复
            </button>
            <button type="button" disabled={busy} onClick={discardPreview} className={buttonClass}>
              不恢复了
            </button>
          </div>
        </div>
      )}

      {rollbacks.length > 0 && (
        <ul className="space-y-2">
          {rollbacks.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {formatTime(Number(r.id))}
                {r.reason === "restore" ? "恢复前的数据" : "撤回前的数据"}
                {describe(r) && `（涉及 ${describe(r)}）`}，保留到 {formatTime(r.deleteAt)}
              </span>
              <button type="button" disabled={busy} onClick={() => void handleUndo(r)} className={buttonClass}>
                换回
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
