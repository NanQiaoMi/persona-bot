"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { PHOTO_NOTE_LIMIT } from "@/lib/chat/photo-text";
import { messagePreviewText } from "@/lib/chat/preview";
import { searchTerms, speakerName, type HistoryHit, type HistoryPage } from "@/lib/chat/history-query";
import { thumbUrl } from "@/lib/media/thumb-url";
import type { ClearedHistory } from "@/lib/storage/history-archive";
import type { ConversationMessage } from "@/lib/storage/types";
import QuoteLine from "./QuoteLine";

interface HistoryPanelProps {
  target: { slug: string } | { groupId: string };
  title: string;
  /** 打开时直接定位到这条（从收藏或记忆跳过来） */
  initialFocusId?: string;
  /** 恢复一份清空过的聊天，成功返回 true */
  onRestore: (clearedId: string) => Promise<boolean>;
  onClose: () => void;
}

interface Context extends HistoryPage {
  focusId: string;
}

const PILL =
  "h-8 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-card)]/90 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-interactive focus-ring cursor-pointer whitespace-nowrap inline-flex items-center disabled:opacity-50 disabled:cursor-default";

function formatAt(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return at.toLocaleString("zh-CN", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const OPEN_FAILED = "这条消息打不开，可能已被删除";

async function fetchPage(
  targetParams: string,
  mode: "before" | "after" | "around",
  id: string,
  limit: number
): Promise<HistoryPage> {
  const params = new URLSearchParams(targetParams);
  params.set(mode, id);
  params.set("limit", String(limit));
  const res = await fetch(`/api/history?${params}`, { cache: "no-store" });
  const data = await res.json();
  if (!data?.success) throw new Error("load failed");
  return data as HistoryPage;
}

/** 命中的词加底色 */
function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (terms.length === 0) return <>{text}</>;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return (
    <>
      {text.split(new RegExp(`(${escaped.join("|")})`, "gi")).map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-[3px] bg-[var(--accent-teal)]/20 text-inherit px-0.5">
            {part}
          </mark>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        )
      )}
    </>
  );
}

/** 你发的照片下面那句描述：TA 过后靠它想起拍了什么。可以改，清空就是删除 */
function PhotoNote({ note, onSave }: { note: string; onSave: (note: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async (text: string) => {
    setSaving(true);
    if (await onSave(text)) setDraft(null);
    setSaving(false);
  };

  if (draft === null) {
    return (
      <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-muted)] break-words">
        {note ? `照片描述：${note}` : "还没有照片描述，TA 过后可能不记得拍了什么"}{" "}
        <button
          type="button"
          onClick={() => setDraft(note)}
          className="px-1 py-1 text-[var(--accent-teal)] hover:underline focus-ring rounded cursor-pointer"
        >
          {note ? "修改" : "写一句"}
        </button>
      </p>
    );
  }
  return (
    <form
      className="mt-1.5 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save(draft);
      }}
    >
      <input
        autoFocus
        value={draft}
        maxLength={PHOTO_NOTE_LIMIT}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // 只收起输入框，不关掉整个聊天记录
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        }}
        aria-label="照片描述"
        placeholder="这张照片拍了什么"
        className="h-9 min-w-0 flex-1 basis-52 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-panel,var(--bg-secondary))] px-4 text-[16px] sm:text-[13px] placeholder:text-[var(--text-muted)] focus-ring"
      />
      <button type="submit" className={PILL} disabled={saving || draft.trim() === note}>
        保存
      </button>
      {note && (
        <button type="button" className={PILL} disabled={saving} onClick={() => void save("")}>
          删除描述
        </button>
      )}
      <button type="button" className={PILL} disabled={saving} onClick={() => setDraft(null)}>
        取消
      </button>
    </form>
  );
}

/** 聊天记录：在完整记录里按关键词 / 日期查找，看前后文，导出 */
export default function HistoryPanel({ target, title, initialFocusId, onRestore, onClose }: HistoryPanelProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusRowRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [day, setDay] = useState("");
  const [photosOnly, setPhotosOnly] = useState(false);
  const [result, setResult] = useState<{ hits: HistoryHit[]; total: number } | null>(null);
  const [context, setContext] = useState<Context | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [cleared, setCleared] = useState<ClearedHistory[]>([]);
  const [restoring, setRestoring] = useState(false);

  const targetParams = new URLSearchParams(target as Record<string, string>).toString();
  const terms = searchTerms(query);
  const hasCondition = terms.length > 0 || Boolean(day) || photosOnly;

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    dialog?.showModal();
    // showModal 会把焦点放到第一个按钮上，这里改到搜索框
    searchRef.current?.focus();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    fetch(`/api/history/cleared?${targetParams}`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (!ignore && data?.success) setCleared(data.items);
      })
      .catch(() => {});
    return () => {
      ignore = true;
    };
  }, [targetParams]);

  const restore = async (id: string) => {
    setRestoring(true);
    if (await onRestore(id)) onClose();
    else setRestoring(false);
  };

  // 停止输入 250ms 后再搜；条件变了就丢掉上一次的结果
  useEffect(() => {
    if (!query.trim() && !day && !photosOnly) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams(targetParams);
        if (query.trim()) params.set("q", query.trim());
        if (photosOnly) params.set("photos", "1");
        if (day) {
          const from = new Date(`${day}T00:00:00`);
          const to = new Date(from);
          to.setDate(to.getDate() + 1);
          params.set("from", from.toISOString());
          params.set("to", to.toISOString());
        }
        const res = await fetch(`/api/history/search?${params}`, { signal: controller.signal, cache: "no-store" });
        const data = await res.json();
        if (!data?.success) throw new Error("search failed");
        setResult({ hits: data.hits, total: data.total });
        setError(null);
      } catch {
        if (!controller.signal.aborted) setError("搜索没成功，请再试一次");
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, day, photosOnly, targetParams]);

  const openContext = async (id: string) => {
    try {
      setContext({ ...(await fetchPage(targetParams, "around", id, 15)), focusId: id });
      setError(null);
    } catch {
      setError(OPEN_FAILED);
    }
  };

  useEffect(() => {
    if (!initialFocusId) return;
    let ignore = false;
    fetchPage(targetParams, "around", initialFocusId, 15)
      .then((page) => {
        if (!ignore) setContext({ ...page, focusId: initialFocusId });
      })
      .catch(() => {
        if (!ignore) setError(OPEN_FAILED);
      });
    return () => {
      ignore = true;
    };
  }, [initialFocusId, targetParams]);

  const savePhotoNote = async (id: string, note: string) => {
    try {
      const res = await fetch("/api/history/photo-note", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target, id, note }),
      });
      const data = await res.json();
      if (!data?.success) throw new Error("save failed");
      const photoNote: string = data.photoNote;
      setContext(
        (prev) => prev && { ...prev, messages: prev.messages.map((m) => (m.id === id ? { ...m, photoNote } : m)) }
      );
      setError(null);
      return true;
    } catch {
      setError("描述没保存成功，请再试一次");
      return false;
    }
  };

  const extend = async (mode: "before" | "after") => {
    if (!context || loadingMore) return;
    const { messages: list, focusId } = context;
    const edge = mode === "before" ? list[0] : list[list.length - 1];
    setLoadingMore(true);
    try {
      const page = await fetchPage(targetParams, mode, edge.id, 30);
      setContext((prev) => {
        if (!prev || prev.focusId !== focusId) return prev;
        return mode === "before"
          ? { ...prev, messages: [...page.messages, ...prev.messages], hasOlder: page.hasOlder }
          : { ...prev, messages: [...prev.messages, ...page.messages], hasNewer: page.hasNewer };
      });
      setError(null);
    } catch {
      setError("加载失败，请再试一次");
    } finally {
      setLoadingMore(false);
    }
  };

  // 打开前后文时把命中的那条滚到中间；之后加载更多不再动
  const focusId = context?.focusId;
  useEffect(() => {
    if (focusId) focusRowRef.current?.scrollIntoView({ block: "center" });
  }, [focusId]);

  const exportHref = (format: "md" | "json") => {
    const params = new URLSearchParams(targetParams);
    params.set("format", format);
    params.set("tz", Intl.DateTimeFormat().resolvedOptions().timeZone);
    return `/api/history/export?${params}`;
  };

  const renderRow = (m: ConversationMessage) => {
    const focused = m.id === focusId;
    const pictures = [m.imageUrl, ...(m.mediaCards || []).map((c) => c.imageUrl)].filter(Boolean) as string[];
    return (
      <div
        key={m.id}
        ref={focused ? focusRowRef : undefined}
        className={`rounded-[14px] px-3 py-2 ${focused ? "bg-[var(--accent-teal)]/10" : ""}`}
      >
        <div className="flex items-baseline gap-2 text-[11px] text-[var(--text-muted)]">
          <span className="font-semibold text-[var(--text-secondary)]">{speakerName(m, title)}</span>
          <span className="tabular-nums">{formatAt(m.timestamp)}</span>
          {m.favoritedAt && <span className="text-[var(--accent-teal)]">已收藏</span>}
        </div>
        {m.quote && <QuoteLine quote={m.quote} className="mt-1 border-[var(--border-strong)] text-[var(--text-muted)]" />}
        <p className="mt-0.5 text-[13.5px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
          <Highlight text={messagePreviewText(m) || (m.imageUrl ? "[图片]" : "")} terms={terms} />
        </p>
        {pictures.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-2">
            {pictures.map((url) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={url} src={thumbUrl(url)} alt="" loading="lazy" className="h-24 rounded-xl object-cover" />
            ))}
          </div>
        )}
        {m.role === "user" && m.imageUrl && (
          <PhotoNote note={m.photoNote ?? ""} onSave={(note) => savePhotoNote(m.id, note)} />
        )}
      </div>
    );
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="聊天记录"
      onCancel={(e) => {
        e.preventDefault();
        if (context) setContext(null);
        else onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-transparent p-0 backdrop:bg-black/35 sm:m-auto sm:h-[min(720px,82dvh)] sm:w-[620px]"
    >
      <div className="flex h-full flex-col overflow-hidden bg-[var(--surface-card)] text-[var(--text-primary)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:rounded-[22px] sm:border sm:border-[var(--border-hairline)]">
        <div className="flex items-center gap-2 px-4 pt-4 pb-3">
          {context && (
            <button type="button" className={PILL} onClick={() => setContext(null)}>
              返回结果
            </button>
          )}
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-[-0.015em]">
            与{title}的聊天记录
          </h2>
          <button type="button" className={PILL} onClick={onClose}>
            关闭
          </button>
        </div>

        {!context && (
          <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索聊天内容"
              aria-label="搜索聊天内容"
              className="h-9 min-w-0 flex-1 basis-48 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-panel,var(--bg-secondary))] px-4 text-[16px] sm:text-[13.5px] placeholder:text-[var(--text-muted)] focus-ring"
            />
            <input
              type="date"
              value={day}
              onChange={(e) => setDay(e.target.value)}
              aria-label="只看某一天"
              className="h-9 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-panel,var(--bg-secondary))] px-3 text-[16px] sm:text-[12.5px] text-[var(--text-secondary)] dark:[color-scheme:dark] focus-ring"
            />
            <button
              type="button"
              aria-pressed={photosOnly}
              onClick={() => setPhotosOnly((on) => !on)}
              className={`${PILL} h-9! ${photosOnly ? "border-[var(--accent-teal)]! bg-[var(--accent-teal)]/10! text-[var(--accent-teal)]!" : ""}`}
            >
              只看照片
            </button>
          </div>
        )}

        {error && (
          <p role="alert" className="px-5 pb-2 text-[12.5px] text-rose-500">
            {error}
          </p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
          {context ? (
            <>
              {context.hasOlder && (
                <div className="flex justify-center py-2">
                  <button type="button" className={PILL} disabled={loadingMore} onClick={() => void extend("before")}>
                    看更早的
                  </button>
                </div>
              )}
              {context.messages.map(renderRow)}
              {context.hasNewer && (
                <div className="flex justify-center py-2">
                  <button type="button" className={PILL} disabled={loadingMore} onClick={() => void extend("after")}>
                    看之后的
                  </button>
                </div>
              )}
            </>
          ) : !hasCondition ? (
            <>
              {cleared.length > 0 && (
                <section aria-label="清空过的聊天" className="mx-1 rounded-[14px] border border-[var(--border-hairline)] px-3 py-1">
                  {cleared.map((item) => (
                    <div key={item.id} className="flex items-center gap-3 py-2 text-[12.5px]">
                      <span className="min-w-0 flex-1 text-[var(--text-secondary)]">
                        {formatAt(new Date(Number(item.id)).toISOString())} 清空的 {item.count} 条
                        <span className="block text-[11px] text-[var(--text-muted)]">
                          {formatAt(new Date(item.deleteAt).toISOString())} 自动删除
                        </span>
                      </span>
                      <button type="button" className={PILL} disabled={restoring} onClick={() => void restore(item.id)}>
                        恢复
                      </button>
                    </div>
                  ))}
                </section>
              )}
              <p className="px-3 py-10 text-center text-[13px] text-[var(--text-muted)]">
                输入关键词，或选一天查看。多个词用空格隔开
              </p>
            </>
          ) : result && result.total === 0 ? (
            <p className="px-3 py-10 text-center text-[13px] text-[var(--text-muted)]">没有找到相关的聊天</p>
          ) : (
            result && (
              <>
                <p aria-live="polite" className="px-3 pb-1 text-[11.5px] text-[var(--text-muted)]">
                  共 {result.total} 条{result.total > result.hits.length ? `，显示最近 ${result.hits.length} 条` : ""}
                </p>
                {result.hits.map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    onClick={() => void openContext(hit.id)}
                    className="block w-full rounded-[14px] px-3 py-2.5 text-left hover:bg-[var(--bg-hover)] transition-colors focus-ring cursor-pointer"
                  >
                    <span className="flex items-baseline gap-2 text-[11px] text-[var(--text-muted)]">
                      <span className="font-semibold text-[var(--text-secondary)]">{hit.speaker}</span>
                      <span className="tabular-nums">{formatAt(hit.timestamp)}</span>
                    </span>
                    <span className="mt-0.5 flex items-start gap-3">
                      {hit.imageUrl && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={thumbUrl(hit.imageUrl)} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
                      )}
                      <span className="min-w-0 text-[13.5px] leading-relaxed break-words">
                        <Highlight text={hit.snippet} terms={terms} />
                      </span>
                    </span>
                  </button>
                ))}
              </>
            )
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] px-4 py-3">
          <span className="mr-auto text-[11.5px] text-[var(--text-muted)]">导出完整聊天</span>
          <a className={PILL} href={exportHref("md")} download>
            Markdown
          </a>
          <a className={PILL} href={exportHref("json")} download>
            JSON
          </a>
        </div>
      </div>
    </dialog>
  );
}
