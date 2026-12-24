"use client";

import { useCallback, useEffect, useState } from "react";
import { describeDate, nextOccurrence, TITLE_MAX, type PersonaDate } from "@/lib/persona/dates";
import { DATES_CHANGED } from "@/lib/ui/dates-changed";
import { confirmDialog } from "@/lib/ui/feedback";

interface Draft {
  id?: string;
  kind: PersonaDate["kind"];
  title: string;
  /** datetime-local 的值，本地时间 */
  at: string;
  repeat: "" | "daily" | "weekly";
  month: number;
  day: number;
}

const cardClass =
  "p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2.5 min-w-0";
const primaryClass =
  "py-1 px-2.5 rounded-full bg-[#18a999] hover:bg-[#149688] disabled:opacity-50 text-white text-[10.5px] font-medium transition-interactive focus-ring cursor-pointer";
const secondaryClass =
  "py-1 px-2.5 rounded-full bg-[var(--surface-card,var(--bg-composer))] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline,var(--border-subtle))] text-[10.5px] font-medium text-[var(--text-primary)] transition-interactive focus-ring cursor-pointer disabled:opacity-50";
const linkClass =
  "text-[#18a999] text-[10.5px] font-medium hover:opacity-80 transition-opacity focus-ring rounded cursor-pointer disabled:opacity-50";
const inputClass =
  "w-full min-w-0 px-2.5 py-1.5 rounded-xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)] focus-within-ring transition-surface";

const pad = (n: number) => String(n).padStart(2, "0");
const toLocalInput = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

function emptyDraft(): Draft {
  const next = new Date();
  next.setHours(next.getHours() + 1, 0, 0, 0);
  return {
    kind: "reminder",
    title: "",
    at: toLocalInput(next),
    repeat: "",
    month: next.getMonth() + 1,
    day: next.getDate(),
  };
}

function toDraft(d: PersonaDate): Draft {
  const base = emptyDraft();
  return {
    ...base,
    id: d.id,
    kind: d.kind,
    title: d.title,
    at: d.at && !d.doneAt ? toLocalInput(new Date(d.at)) : base.at,
    repeat: d.repeat ?? "",
    month: d.month ?? base.month,
    day: d.day ?? base.day,
  };
}

/** 资料库「日子」：到点提醒，和每年的生日、纪念日 */
export default function DatesPanel({ slug, personaName }: { slug: string; personaName: string }) {
  const endpoint = `/api/personas/${encodeURIComponent(slug)}/dates`;
  const [loaded, setLoaded] = useState<{ items: PersonaDate[]; now: Date } | null>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  const call = useCallback(
    async (url: string, init: RequestInit, fallback: string) => {
      try {
        const res = await fetch(url, { cache: "no-store", ...init });
        const data = await res.json().catch(() => null);
        if (!res.ok || !Array.isArray(data?.items)) {
          setError(data?.error || fallback);
          return false;
        }
        setLoaded({ items: data.items as PersonaDate[], now: new Date() });
        setError("");
        return true;
      } catch {
        setError(`网络异常，${fallback}`);
        return false;
      }
    },
    []
  );

  useEffect(() => {
    const load = () => void call(endpoint, {}, "没读出来");
    load();
    window.addEventListener(DATES_CHANGED, load);
    return () => window.removeEventListener(DATES_CHANGED, load);
  }, [call, endpoint]);

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    const at = new Date(draft.at);
    const ok = await call(
      endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...draft, at: Number.isNaN(at.getTime()) ? "" : at.toISOString() }),
      },
      "没存上"
    );
    setBusy(false);
    if (ok) setDraft(null);
  };

  const remove = async (d: PersonaDate) => {
    const ok = await confirmDialog({
      title: `删除「${d.title}」？`,
      description: d.kind === "reminder" ? "删掉后到点不会再提醒。" : "删掉后每年到时不会再想起。",
      confirmText: "删除",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    await call(`${endpoint}?id=${encodeURIComponent(d.id)}`, { method: "DELETE" }, "没删掉");
    setBusy(false);
  };

  const now = loaded?.now ?? new Date(0);
  const groups = (["reminder", "yearly"] as const).map((kind) => ({
    kind,
    label: kind === "reminder" ? "提醒" : "每年的日子",
    items: (loaded?.items ?? [])
      .filter((d) => d.kind === kind)
      // 快到的在前，提醒过的放最后
      .sort((a, b) => (nextOccurrence(a, now)?.getTime() ?? Infinity) - (nextOccurrence(b, now)?.getTime() ?? Infinity)),
  }));

  const form = draft && (
    <div className="space-y-2 p-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))]">
      {!draft.id && (
        <div className="flex gap-1.5" role="group" aria-label="类型">
          {(["reminder", "yearly"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={draft.kind === kind}
              onClick={() => setDraft({ ...draft, kind })}
              className={draft.kind === kind ? primaryClass : secondaryClass}
            >
              {kind === "reminder" ? "到点提醒" : "每年的日子"}
            </button>
          ))}
        </div>
      )}
      <input
        aria-label="什么事"
        className={inputClass}
        maxLength={TITLE_MAX}
        value={draft.title}
        placeholder={draft.kind === "reminder" ? "什么事，例如：交房租" : "什么日子，例如：我的生日"}
        onChange={(e) => setDraft({ ...draft, title: e.target.value })}
      />
      {draft.kind === "reminder" ? (
        <>
          <input
            type="datetime-local"
            aria-label="提醒时间"
            className={inputClass}
            value={draft.at}
            onChange={(e) => setDraft({ ...draft, at: e.target.value })}
          />
          <select
            aria-label="重复"
            className={inputClass}
            value={draft.repeat}
            onChange={(e) => setDraft({ ...draft, repeat: e.target.value as Draft["repeat"] })}
          >
            <option value="">只提醒一次</option>
            <option value="daily">每天</option>
            <option value="weekly">每周这一天</option>
          </select>
        </>
      ) : (
        <div className="flex gap-1.5">
          {(["month", "day"] as const).map((field) => (
            <select
              key={field}
              aria-label={field === "month" ? "月" : "日"}
              className={inputClass}
              value={draft[field]}
              onChange={(e) => setDraft({ ...draft, [field]: Number(e.target.value) })}
            >
              {range(field === "month" ? 12 : 31).map((n) => (
                <option key={n} value={n}>
                  {n} {field === "month" ? "月" : "日"}
                </option>
              ))}
            </select>
          ))}
        </div>
      )}
      <div className="flex gap-1.5">
        <button type="button" disabled={busy || !draft.title.trim()} onClick={() => void save()} className={primaryClass}>
          保存
        </button>
        <button
          type="button"
          onClick={() => {
            setDraft(null);
            setError("");
          }}
          className={secondaryClass}
        >
          取消
        </button>
      </div>
    </div>
  );

  return (
    <div className="space-y-3 min-w-0">
      <div className={cardClass}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">日子与提醒</span>
          {!draft && (
            <button type="button" onClick={() => setDraft(emptyDraft())} className={secondaryClass}>
              + 添加
            </button>
          )}
        </div>
        <p className="text-[10.5px] text-[var(--text-muted)] leading-relaxed">
          聊天里说「明天 8 点提醒我交房租」「我生日是 3 月 5 号」，{personaName} 会自己记下来。
        </p>
        <p className="text-[10.5px] text-amber-600 dark:text-amber-400 leading-relaxed">
          要开着 PersonaBot 才能准点提醒，关掉或电脑睡眠时只能事后补上。吃药、赶飞机这类不能误的事，请另外设闹钟。
        </p>
        {draft && !draft.id && form}
        {error && (
          <p role="alert" className="px-2.5 py-1.5 rounded-xl bg-rose-500/[0.08] border border-rose-500/20 text-[10.5px] text-rose-500">
            {error}
          </p>
        )}
      </div>

      {groups.map(({ kind, label, items }) => (
        <div key={kind} className={cardClass}>
          <div className="text-[11px] font-semibold text-[var(--text-primary)]">{label}</div>
          {items.length === 0 ? (
            <p className="text-[10.5px] text-[var(--text-muted)]">
              {loaded ? "还没有" : error ? "没读出来" : "读取中…"}
            </p>
          ) : (
            <ul className="space-y-2">
              {items.map((d) =>
                draft?.id === d.id ? (
                  <li key={d.id}>{form}</li>
                ) : (
                  <li
                    key={d.id}
                    className={`p-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))] ${d.doneAt ? "opacity-60" : ""}`}
                  >
                    <div className="text-[11.5px] font-medium text-[var(--text-primary)] break-words">{d.title}</div>
                    <div className="text-[10.5px] text-[var(--text-muted)] tabular-nums mt-0.5">
                      {describeDate(d, now).replace(/「.*」$/, "")}
                      {d.doneAt && " · 已提醒"}
                    </div>
                    {d.source && (
                      <div className="text-[10px] text-[var(--text-muted)] mt-1 break-words">
                        来自你 {new Date(d.source.at).getMonth() + 1} 月 {new Date(d.source.at).getDate()} 日说的「{d.source.text}」
                      </div>
                    )}
                    <div className="flex gap-3 mt-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setDraft(toDraft(d));
                          setError("");
                        }}
                        className={linkClass}
                      >
                        {d.doneAt ? "再提醒一次" : "修改"}
                      </button>
                      <button type="button" disabled={busy} onClick={() => void remove(d)} className={linkClass}>
                        删除
                      </button>
                    </div>
                  </li>
                )
              )}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
