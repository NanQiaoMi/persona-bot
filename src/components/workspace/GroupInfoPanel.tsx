"use client";

import { useEffect, useRef, useState } from "react";
import { SUMMARY_MAX_CHARS } from "@/lib/persona/summary-limit";
import type { GroupChat, PersonaSummary } from "@/lib/storage/types";
import BlobMascot, { getMascotConfigForPersona } from "./BlobMascot";

const PILL =
  "h-8 pointer-coarse:h-10 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)]/90 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-interactive focus-ring cursor-pointer whitespace-nowrap inline-flex items-center disabled:opacity-50 disabled:cursor-default";

interface Memory {
  text: string;
  updatedAt: string | null;
}

/** 群资料：群里有谁，以及这个群记得的事（可以改、可以清空） */
export default function GroupInfoPanel({
  group,
  members,
  onClose,
}: {
  group: GroupChat;
  members: PersonaSummary[];
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [memory, setMemory] = useState<Memory | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const url = `/api/groups/${encodeURIComponent(group.id)}/memory`;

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
    fetch(url, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (ignore) return;
        if (!data?.success) throw new Error("load failed");
        setMemory({ text: data.text, updatedAt: data.updatedAt });
        setDraft(data.text);
      })
      .catch(() => {
        if (!ignore) setNotice({ text: "没加载出来，关掉再打开试试", error: true });
      });
    return () => {
      ignore = true;
    };
  }, [url]);

  const save = async () => {
    if (!memory) return;
    setSaving(true);
    try {
      const res = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: draft, updatedAt: memory.updatedAt }),
      });
      const data = await res.json();
      if (res.status === 409) {
        // 你写的先留着；再点一次保存就以你写的为准
        setMemory({ text: data.text, updatedAt: data.updatedAt });
        setNotice({ text: "刚刚群里又记下了新内容。再点一次保存，会用你写的这份替换它", error: true });
        return;
      }
      if (!data?.success) throw new Error("save failed");
      setMemory({ text: data.text, updatedAt: data.updatedAt });
      setDraft(data.text);
      setNotice({ text: data.text ? "已保存" : "已清空" });
    } catch {
      setNotice({ text: "没保存成功，请再试一次", error: true });
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="群资料"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-transparent p-0 backdrop:bg-black/35 sm:m-auto sm:h-fit sm:max-h-[82dvh] sm:w-[520px]"
    >
      <div className="flex h-full sm:h-auto sm:max-h-[82dvh] flex-col overflow-hidden bg-[var(--surface-card)] text-[var(--text-primary)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:rounded-[22px] sm:border sm:border-[var(--border-hairline)]">
        <div className="flex items-center gap-2 px-5 pt-4 pb-3">
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-[-0.015em]">{group.name}</h2>
          <button type="button" className={PILL} onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">
          <h3 className="text-[12px] text-[var(--text-muted)]">群成员</h3>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
            <li className="flex h-7 items-center text-[13px]">你（群主）</li>
            {members.map((m, i) => {
              const cfg = getMascotConfigForPersona(m.slug, m.profile, i);
              return (
                <li key={m.slug} className="flex h-7 items-center gap-1.5 text-[13px]">
                  <BlobMascot shape={cfg.shape} color={cfg.color} image={cfg.image} size={22} trackPointer={false} animated={false} />
                  {m.name}
                </li>
              );
            })}
          </ul>

          <label htmlFor="group-memory" className="mt-5 block text-[12px] text-[var(--text-muted)]">
            群里记得的事
          </label>
          <textarea
            id="group-memory"
            value={draft}
            disabled={!memory}
            maxLength={Math.max(SUMMARY_MAX_CHARS, draft.length)}
            onChange={(e) => {
              setDraft(e.target.value);
              setNotice(null);
            }}
            rows={9}
            placeholder={memory ? "还没有。聊得多了会自动记下，也可以自己写，一行一件事" : "正在加载…"}
            className="mt-2 w-full resize-y rounded-[14px] border border-[var(--border-hairline)] bg-[var(--surface-panel,var(--bg-secondary))] px-4 py-3 text-[16px] sm:text-[13.5px] leading-relaxed placeholder:text-[var(--text-muted)] focus-ring"
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className={PILL} disabled={!memory || saving || draft.trim() === memory.text} onClick={() => void save()}>
              保存
            </button>
            <button
              type="button"
              className={PILL}
              disabled={!draft || saving}
              onClick={() => {
                setDraft("");
                setNotice({ text: "点「保存」后才会真的清空" });
              }}
            >
              清空
            </button>
            {notice && (
              <span role={notice.error ? "alert" : "status"} className={`text-[12px] ${notice.error ? "text-rose-500" : "text-[var(--text-muted)]"}`}>
                {notice.text}
              </span>
            )}
          </div>
          <p className="mt-3 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
            较早的聊天会自动整理成这几行，群里的人靠它接上以前的话题。只在这个群里用，不会带进单聊。改动或清空都不影响聊天记录。
          </p>
        </div>
      </div>
    </dialog>
  );
}
