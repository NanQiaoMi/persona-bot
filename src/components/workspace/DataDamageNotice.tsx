"use client";

import { useEffect, useState } from "react";
import type { AutoBackupInfo } from "@/lib/backup/auto-backup";
import type { RestoreRequest } from "@/components/settings/BackupPanel";
import type { DamagedFile } from "@/lib/storage/damaged-files";

const DISMISSED_KEY = "personabot:damaged-files-seen";
/** 等本次聊天的数据读完再查，刚发现的损坏才查得到 */
const CHECK_DELAY_MS = 1500;

export async function fetchDamagedFiles(): Promise<DamagedFile[]> {
  const res = await fetch("/api/health/data", { cache: "no-store" });
  const data = await res.json().catch(() => null);
  return Array.isArray(data?.damaged) ? data.damaged : [];
}

/** 损坏的文件属于哪个角色、群或设置；其余的不在备份里 */
function restoreItems(files: DamagedFile[]): string[] {
  const keys = files.flatMap(({ file }) => {
    if (file.startsWith(".data/settings.json.")) return ["settings"];
    if (file.startsWith(".data/my-moments.json.")) return ["my-moments.json"];
    return /^(?:\.data\/)?((?:exes|groups)\/[^/]+)\//.exec(file)?.[1] ?? [];
  });
  return [...new Set(keys)];
}

/** 发现损坏之前最近的一份自动备份；没有就返回 null */
async function findIntactBackup(files: DamagedFile[]): Promise<AutoBackupInfo | null> {
  const res = await fetch("/api/backup/restore", { cache: "no-store" });
  const data = await res.json().catch(() => null);
  const list: AutoBackupInfo[] = Array.isArray(data?.auto?.list) ? data.auto.list : [];
  const firstDamage = Math.min(...files.map((f) => Date.parse(f.at)));
  return list.find((b) => Number(b.id) < firstDamage) ?? null;
}

function readDismissed(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) || "[]");
    return Array.isArray(saved) ? saved.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** 损坏文件清单：提示条和设置里共用 */
export function DamagedFileList({ files }: { files: DamagedFile[] }) {
  return (
    <ul className="space-y-2.5">
      {files.map((f) => (
        <li key={f.id} className="min-w-0">
          <p className="text-[var(--text-primary)]">
            {f.owner ? `「${f.owner}」的${f.label}` : f.label}：{f.effect}。
          </p>
          <p className="break-all text-[11px] text-[var(--text-muted)]">
            {new Date(f.at).toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            发现，原文件留在 {f.file}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** 数据文件损坏时在顶部说明；关掉后同一个文件不再提示，设置里仍能看到 */
export default function DataDamageNotice({
  checkKey,
  onRestore,
}: {
  checkKey: string;
  onRestore: (request: RestoreRequest) => void;
}) {
  const [files, setFiles] = useState<DamagedFile[]>([]);
  const [backup, setBackup] = useState<AutoBackupInfo | null>(null);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      fetchDamagedFiles()
        .then(async (all) => {
          const dismissed = new Set(readDismissed());
          const fresh = all.filter((f) => !dismissed.has(f.id));
          const intact = restoreItems(fresh).length > 0 ? await findIntactBackup(fresh).catch(() => null) : null;
          if (!active) return;
          setBackup(intact);
          setFiles(fresh);
        })
        .catch(() => {});
    }, CHECK_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [checkKey]);

  if (files.length === 0) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify([...readDismissed(), ...files.map((f) => f.id)].slice(-200)));
    } catch {
      // 存不了就只关这一次
    }
    setFiles([]);
  };

  return (
    <div
      role="alert"
      className="fixed left-1/2 top-16 z-40 w-[min(calc(100%-2rem),520px)] -translate-x-1/2 space-y-3 rounded-2xl bg-[var(--surface-card)] p-4 text-[12.5px] leading-relaxed text-[var(--text-secondary)] shadow-[var(--popover-shadow)]"
    >
      <p className="font-medium text-[var(--text-primary)]">有 {files.length} 份数据损坏，没能读出来</p>
      <div className="max-h-[40dvh] overflow-y-auto">
        <DamagedFileList files={files} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {backup
            ? `有一份 ${new Date(Number(backup.id)).toLocaleDateString("zh-CN", { month: "long", day: "numeric" })} 的自动备份，可以先看看再决定。`
            : "有备份的话，可以在「设置 → 备份与恢复」里恢复。"}
        </span>
        <button
          type="button"
          onClick={dismiss}
          className="ml-auto shrink-0 cursor-pointer rounded-full border border-[var(--border-strong)] px-3.5 py-1.5 font-medium text-[var(--text-primary)] transition-interactive hover:bg-[var(--bg-hover)] focus-ring"
        >
          知道了
        </button>
        {backup && (
          <button
            type="button"
            onClick={() => {
              onRestore({ backupId: backup.id, items: restoreItems(files) });
              setFiles([]);
            }}
            className="shrink-0 cursor-pointer rounded-full bg-[var(--text-primary)] px-3.5 py-1.5 font-medium text-[var(--bg-primary)] transition-interactive hover:opacity-90 focus-ring"
          >
            从备份恢复…
          </button>
        )}
      </div>
    </div>
  );
}
