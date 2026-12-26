"use client";

import { useMemo, useState } from "react";
import { MEMORY_TEXT_MAX, parseMemoryItems, type MemoryAction, type MemoryItem } from "@/lib/persona/memory-items";
import type { PersonaRecord } from "@/lib/storage/types";
import { showToast } from "@/lib/ui/feedback";
import AboutMeCard from "./AboutMeCard";
import { cardClass, errorClass, inputClass, itemClass, linkClass, primaryClass, secondaryClass } from "./panel-styles";

const PAGE = 30;

interface Props {
  persona: PersonaRecord;
  onPersonaUpdated: (persona: PersonaRecord) => void;
  onSaveAll: (memoriesMd: string) => Promise<void>;
  /** 打开聊天记录并定位到这条消息 */
  onOpenMessage: (messageId: string) => void;
}

/** 资料库「记忆」：逐条查看和管理，整篇编辑作为高级入口保留 */
export default function MemoriesPanel({ persona, onPersonaUpdated, onSaveAll, onOpenMessage }: Props) {
  const [query, setQuery] = useState("");
  const [section, setSection] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<{ item: MemoryItem; text: string } | null>(null);
  const [wholeText, setWholeText] = useState<string | null>(null);
  const [showForgotten, setShowForgotten] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const items = useMemo(
    () => parseMemoryItems(persona.memoriesMd, persona.spec?.memoryStats),
    [persona.memoriesMd, persona.spec?.memoryStats]
  );
  const sections = useMemo(() => [...new Set(items.map((i) => i.section))], [items]);
  // 选中的类别被删空后回到全部
  const activeSection = section === "pinned" || sections.includes(section.slice(2)) ? section : "";
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matched = items.filter(
    (i) =>
      (!activeSection || (activeSection === "pinned" ? i.pinned : i.section === activeSection.slice(2))) &&
      words.every((w) => i.raw.toLowerCase().includes(w))
  );
  const forgotten = [...(persona.spec?.forgotten ?? [])].reverse();

  const run = async (action: MemoryAction): Promise<{ forgottenId?: string } | null> => {
    setBusy(true);
    try {
      const res = await fetch(`/api/personas/${encodeURIComponent(persona.slug)}/memories`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action),
      });
      const data = await res.json().catch(() => null);
      if (data?.persona) onPersonaUpdated(data.persona);
      if (!res.ok || !data?.success) {
        setError(data?.error || "没存上，请再试一次");
        return null;
      }
      setError("");
      return data;
    } catch {
      setError("网络异常，没存上");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: MemoryItem) => {
    const done = await run({ action: "delete", line: item.line, raw: item.raw });
    const id = done?.forgottenId;
    if (id) {
      showToast("已删除，以后也不会再记回来", "success", {
        label: "撤销",
        onClick: () => void run({ action: "restore", id }),
      });
    }
  };

  if (wholeText !== null) {
    return (
      <div className={cardClass}>
        <div className="text-[12px] font-semibold text-[var(--text-primary)]">整篇编辑</div>
        <p className="text-[10.5px] text-[var(--text-muted)] leading-relaxed">
          在这里删掉的内容，以后聊到可能又会被记下。想让 TA 不再记，请回到列表里逐条删除。
        </p>
        <textarea
          aria-label="整篇记忆"
          value={wholeText}
          onChange={(e) => setWholeText(e.target.value)}
          rows={16}
          className={`${inputClass} font-mono leading-relaxed`}
        />
        <div className="flex gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onSaveAll(wholeText);
              setBusy(false);
              setWholeText(null);
            }}
            className={primaryClass}
          >
            保存
          </button>
          <button type="button" onClick={() => setWholeText(null)} className={secondaryClass}>
            取消
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className={cardClass}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            共同记忆 <span className="font-normal text-[var(--text-muted)] tabular-nums">{items.length} 条</span>
          </span>
          <button type="button" onClick={() => setWholeText(persona.memoriesMd)} className={linkClass}>
            整篇编辑
          </button>
        </div>
        <div className="flex gap-1.5">
          <input
            type="search"
            aria-label="搜索记忆"
            placeholder="搜索"
            className={inputClass}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(PAGE);
            }}
          />
          <select
            aria-label="类别"
            className={inputClass}
            value={activeSection}
            onChange={(e) => {
              setSection(e.target.value);
              setLimit(PAGE);
            }}
          >
            <option value="">全部类别</option>
            <option value="pinned">重要的</option>
            {sections.map((s) => (
              <option key={s} value={`s:${s}`}>
                {s}
              </option>
            ))}
          </select>
        </div>
        {error && (
          <p role="alert" className={errorClass}>
            {error}
          </p>
        )}
        {matched.length === 0 ? (
          <p className="text-[10.5px] text-[var(--text-muted)]">{items.length ? "没有符合的记忆" : "还没有记忆，聊着聊着就有了"}</p>
        ) : (
          <ul className="space-y-2">
            {matched.slice(0, limit).map((item) => (
              <li key={`${item.line}:${item.raw}`} className={itemClass}>
                {editing?.item.line === item.line && editing.item.raw === item.raw ? (
                  <div className="space-y-2">
                    <textarea
                      aria-label="修改记忆"
                      autoFocus
                      rows={3}
                      maxLength={Math.max(MEMORY_TEXT_MAX, item.text.length)}
                      className={inputClass}
                      value={editing.text}
                      onChange={(e) => setEditing({ item, text: e.target.value })}
                    />
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        disabled={busy || !editing.text.trim()}
                        onClick={async () => {
                          if (await run({ action: "edit", line: item.line, raw: item.raw, text: editing.text })) setEditing(null);
                        }}
                        className={primaryClass}
                      >
                        保存
                      </button>
                      <button type="button" onClick={() => setEditing(null)} className={secondaryClass}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="text-[11.5px] text-[var(--text-primary)] leading-relaxed break-words">
                      {item.pinned && <span className="mr-1 text-amber-600 dark:text-amber-400">★</span>}
                      {item.text.replace(/\*\*/g, "")}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] mt-0.5 break-words">
                      {[item.label, item.section].filter(Boolean).join(" · ")}
                    </div>
                    {item.source && (
                      <div className="text-[10.5px] text-[var(--text-secondary)] mt-1 break-words line-clamp-2">
                        你说过：「{item.source.quote}」
                      </div>
                    )}
                    <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1.5">
                      {item.source?.messageId && (
                        <button type="button" onClick={() => onOpenMessage(item.source!.messageId!)} className={linkClass}>
                          看原话
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        aria-pressed={item.pinned}
                        onClick={() => void run({ action: item.pinned ? "unpin" : "pin", line: item.line, raw: item.raw })}
                        className={linkClass}
                      >
                        {item.pinned ? "取消重要" : "标为重要"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setEditing({ item, text: item.text });
                          setError("");
                        }}
                        className={linkClass}
                      >
                        修改
                      </button>
                      <button type="button" disabled={busy} onClick={() => void remove(item)} className={linkClass}>
                        删除
                      </button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {matched.length > limit && (
          <button type="button" onClick={() => setLimit(limit + PAGE)} className={secondaryClass}>
            再显示一些（还有 {matched.length - limit} 条）
          </button>
        )}
        {forgotten.length > 0 && (
          <div className="space-y-2">
            <button type="button" aria-expanded={showForgotten} onClick={() => setShowForgotten(!showForgotten)} className={linkClass}>
              不再记的内容（{forgotten.length}）{showForgotten ? "收起" : "查看"}
            </button>
            {showForgotten && (
              <ul className="space-y-2">
                {forgotten.map((f) => (
                  <li key={f.id} className={itemClass}>
                    <div className="text-[11px] text-[var(--text-secondary)] break-words">{f.text.replace(/\*\*/g, "")}</div>
                    <div className="flex items-center gap-3 mt-1">
                      <span className="text-[10px] text-[var(--text-muted)]">{f.edited ? "改掉的旧说法" : "已删除"}</span>
                      {f.raw && (
                        <button type="button" disabled={busy} onClick={() => void run({ action: "restore", id: f.id })} className={linkClass}>
                          放回记忆
                        </button>
                      )}
                      <button type="button" disabled={busy} onClick={() => void run({ action: "allow", id: f.id })} className={linkClass}>
                        允许再记
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      <AboutMeCard slug={persona.slug} personaName={persona.name} />
    </>
  );
}
