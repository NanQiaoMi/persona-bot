"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { HistoryHit } from "@/lib/chat/history-query";
import { thumbUrl } from "@/lib/media/thumb-url";
import type { RecapView } from "@/lib/persona/recap-note";

const PILL =
  "h-8 pointer-coarse:h-10 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)]/90 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-40 disabled:cursor-default transition-interactive focus-ring cursor-pointer whitespace-nowrap inline-flex items-center justify-center";
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/** 按你这边的日期算，不管服务器在哪个时区 */
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const monthLabel = (month: string) => {
  const [y, m] = month.split("-");
  return `${y} 年 ${Number(m)} 月`;
};

const dayLabel = (iso: string) => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : `${at.getMonth() + 1} 月 ${at.getDate()} 日`;
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h3 className="mb-2 text-[12px] font-medium text-[var(--text-muted)]">{title}</h3>
      {children}
    </section>
  );
}

async function readJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!data?.success) throw new Error(data?.error || "没加载出来，请再试一次");
  return data as T;
}

/** 相处回顾：每个角色每月一页，全在本机统计；只有点「让 TA 写一句」才调用模型 */
export default function RecapPanel({
  personas,
  initialSlug,
  onOpenMessage,
  onClose,
}: {
  personas: Array<{ slug: string; name: string }>;
  initialSlug: string;
  /** 看原话：回到聊天记录里的那一条 */
  onOpenMessage: (persona: { slug: string; name: string }, messageId: string) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [slug, setSlug] = useState(() =>
    personas.some((p) => p.slug === initialSlug) ? initialSlug : (personas[0]?.slug ?? "")
  );
  const [month, setMonth] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; view?: RecapView; error?: string } | null>(null);
  const [writing, setWriting] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const persona = personas.find((p) => p.slug === slug);
  const key = `${slug}|${month ?? ""}`;
  // 切换后旧的先不显示，免得把上一个人的内容看成这一个的
  const current = loaded?.key === key ? loaded : null;
  const view = current?.view;
  const recap = view?.recap;
  const keyRef = useRef(key);
  useEffect(() => {
    keyRef.current = key;
  }, [key]);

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
    const query = new URLSearchParams({ slug, tz: browserZone(), ...(month ? { month } : {}) });
    fetch(`/api/recap?${query}`, { cache: "no-store" })
      .then((res) => readJson<RecapView>(res))
      .then((data) => {
        if (!ignore) setLoaded({ key, view: data });
      })
      .catch((err: Error) => {
        if (!ignore) setLoaded({ key, error: err.message });
      });
    return () => {
      ignore = true;
    };
  }, [key, month, slug]);

  const go = (nextSlug: string, nextMonth: string | null) => {
    setNoteError(null);
    setSlug(nextSlug);
    setMonth(nextMonth);
  };

  const writeNote = async () => {
    if (!recap || writing) return;
    const askedKey = key;
    setWriting(true);
    setNoteError(null);
    try {
      const { note } = await readJson<{ note: RecapView["note"] }>(
        await fetch("/api/recap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug, month: recap.month, tz: browserZone() }),
        })
      );
      setLoaded((prev) => (prev?.key === askedKey && prev.view ? { ...prev, view: { ...prev.view, note } } : prev));
    } catch (err) {
      if (keyRef.current === askedKey) setNoteError(err instanceof Error ? err.message : "没写成，请再试一次");
    } finally {
      setWriting(false);
    }
  };

  const open = (hit: HistoryHit) => {
    if (persona) onOpenMessage(persona, hit.id);
  };
  const at = recap && view ? view.months.indexOf(recap.month) : -1;
  const most = recap ? Math.max(1, ...recap.perDay) : 1;

  return (
    <dialog
      ref={dialogRef}
      aria-label="相处回顾"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-transparent p-0 backdrop:bg-black/35 sm:m-auto sm:h-[min(760px,86dvh)] sm:w-[620px]"
    >
      <div className="flex h-full flex-col overflow-hidden bg-[var(--surface-card)] text-[var(--text-primary)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:rounded-[22px] sm:border sm:border-[var(--border-hairline)]">
        <div className="flex items-center gap-2 px-4 pt-4 pb-3">
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-[-0.015em]">相处回顾</h2>
          <select
            aria-label="和谁的回顾"
            value={slug}
            disabled={writing}
            onChange={(e) => go(e.target.value, null)}
            className="h-8 pointer-coarse:h-10 max-w-[45%] rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)] px-3 text-[16px] sm:text-[12px] focus-ring cursor-pointer"
          >
            {personas.map((p) => (
              <option key={p.slug} value={p.slug}>
                {p.name}
              </option>
            ))}
          </select>
          <button type="button" className={PILL} onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">
          {!current && <p className="py-10 text-center text-[13px] text-[var(--text-muted)]">正在加载…</p>}
          {current?.error && (
            <p role="alert" className="py-10 text-center text-[13px] text-rose-500">
              {current.error}
            </p>
          )}
          {view && !recap && (
            <p className="py-10 text-center text-[13px] text-[var(--text-muted)]">
              还没和 {persona?.name} 聊过。聊几句，这里就会有内容
            </p>
          )}
          {view && recap && (
            <>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  className={PILL}
                  disabled={writing || at >= view.months.length - 1}
                  onClick={() => go(slug, view.months[at + 1])}
                >
                  ‹ 更早
                </button>
                <p className="text-[17px] font-semibold tracking-[-0.02em] tabular-nums">{monthLabel(recap.month)}</p>
                <button type="button" className={PILL} disabled={writing || at <= 0} onClick={() => go(slug, view.months[at - 1])}>
                  更近 ›
                </button>
              </div>

              <div className="mt-4 rounded-[16px] bg-[var(--surface-panel,var(--bg-secondary))] px-4 py-3.5">
                {view.note ? (
                  <p className="text-[14px] leading-relaxed break-words">
                    <span className="text-[var(--text-muted)]">{persona?.name}：</span>
                    {view.note.text}
                  </p>
                ) : (
                  <p className="text-[13px] text-[var(--text-muted)]">可以让 {persona?.name} 说说这个月</p>
                )}
                <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <button type="button" className={PILL} disabled={writing} onClick={() => void writeNote()}>
                    {writing ? "正在写…" : view.note ? "重新写一句" : "让 TA 写一句"}
                  </button>
                  <span className="text-[11.5px] text-[var(--text-muted)]">会调用一次模型，把这个月的部分聊天发给它</span>
                </div>
                {noteError && (
                  <p role="alert" className="mt-2 text-[12.5px] text-rose-500">
                    {noteError}
                  </p>
                )}
              </div>

              <Section title="聊天的日子">
                <p className="text-[14px] leading-relaxed">
                  聊了 <strong>{recap.activeDays}</strong> 天{recap.streak > 1 && <>，最长连着 {recap.streak} 天</>}。你说了 {recap.mine} 句，
                  {persona?.name} 说了 {recap.theirs} 句
                </p>
                <div className="mt-3 grid max-w-[320px] grid-cols-7 gap-1 text-center text-[11px] tabular-nums">
                  {WEEKDAYS.map((d) => (
                    <span key={d} aria-hidden="true" className="text-[var(--text-muted)]">
                      {d}
                    </span>
                  ))}
                  {recap.perDay.map((count, i) => (
                    <span
                      key={i}
                      title={count > 0 ? `${i + 1} 日，你说了 ${count} 句` : undefined}
                      style={{
                        ...(i === 0 ? { gridColumnStart: recap.firstWeekday + 1 } : {}),
                        ...(count > 0
                          ? { background: `color-mix(in srgb, var(--accent-teal) ${Math.round(18 + (count / most) * 42)}%, transparent)` }
                          : {}),
                      }}
                      className={`flex h-7 items-center justify-center rounded-[8px] ${count > 0 ? "font-medium" : "text-[var(--text-muted)]"}`}
                    >
                      {i + 1}
                    </span>
                  ))}
                </div>
              </Section>

              {recap.topics.length > 0 && (
                <Section title="你常提到">
                  <ul className="flex flex-wrap gap-1.5">
                    {recap.topics.map((t) => (
                      <li
                        key={t.word}
                        className="rounded-full border border-[var(--border-hairline)] bg-[var(--surface-panel,var(--bg-secondary))] px-3 py-1 text-[12.5px]"
                      >
                        {t.word} <span className="text-[11px] tabular-nums text-[var(--text-muted)]">{t.count} 次</span>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}

              {recap.memories.length > 0 && (
                <Section title={`${persona?.name} 新记住的事`}>
                  <ul className="space-y-2 text-[13.5px] leading-relaxed">
                    {recap.memories.map((m, i) => (
                      <li key={i} className="break-words">
                        {m.text}
                        {m.quote && <span className="block text-[12px] text-[var(--text-muted)]">你说过：「{m.quote}」</span>}
                      </li>
                    ))}
                  </ul>
                </Section>
              )}

              {recap.favorites.length > 0 && (
                <Section title="你收藏的话">
                  <ul className="-mx-2">
                    {recap.favorites.map((f) => (
                      <li key={f.id}>
                        <button
                          type="button"
                          onClick={() => open(f)}
                          className="w-full rounded-[14px] px-2 py-2 text-left hover:bg-[var(--bg-hover)] transition-colors focus-ring cursor-pointer"
                        >
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {f.speaker} · {dayLabel(f.timestamp)}
                          </span>
                          <span className="block text-[13.5px] leading-relaxed break-words">{f.snippet}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}

              {recap.photos.length > 0 && (
                <Section title={`照片 · ${recap.photoTotal} 张`}>
                  <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                    {recap.photos.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        aria-label={`${p.speaker} ${dayLabel(p.timestamp)}的照片`}
                        onClick={() => open(p)}
                        className="aspect-square overflow-hidden rounded-[10px] border border-[var(--border-hairline)] focus-ring cursor-pointer"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={thumbUrl(p.imageUrl)} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                      </button>
                    ))}
                  </div>
                  {recap.photoTotal > recap.photos.length && (
                    <p className="mt-1.5 text-[11.5px] text-[var(--text-muted)]">只显示最近 {recap.photos.length} 张</p>
                  )}
                </Section>
              )}
            </>
          )}
        </div>
        <p className="border-t border-[var(--border-hairline)] px-4 py-3 text-[11.5px] text-[var(--text-muted)]">
          只统计你们的单聊，全在这台电脑上算；清空的聊天不算在内
        </p>
      </div>
    </dialog>
  );
}
