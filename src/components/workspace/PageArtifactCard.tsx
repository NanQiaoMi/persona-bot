"use client";

import { memo, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { PageArtifactCardData, SearchResultItem } from "@/lib/storage/types";

interface PageArtifactCardProps {
  card: PageArtifactCardData;
}

function formatTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** 整理角色回复用于展示：去掉 Markdown 加粗 / 标题符号；相邻段落里前一段只是后一段的开头（流式重复）时去掉前一段 */
export function tidyPersonaTake(text: string): string {
  const paras = (text || "")
    .replace(/\*\*/g, "")
    .replace(/^\s*#{1,6}\s*/gm, "")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const kept: string[] = [];
  paras.forEach((p, i) => {
    const next = paras[i + 1];
    if (next && next !== p && next.startsWith(p)) return;
    if (kept[kept.length - 1] === p) return;
    kept.push(p);
  });
  return kept.join("\n\n");
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </svg>
  );
}

function DocGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 3.5h6.5L18 8v12a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20V4a.5.5 0 0 1 .5-.5Z" />
      <path d="M13.5 3.5V8H18" />
      <path d="M10 12h4.5M10 15.5h4.5" />
    </svg>
  );
}

/** 要点后面的来源角标：[1] [2]，点击打开对应网页（不触发展开卡片） */
function SourceRefs({ refs, sources }: { refs: number[]; sources: SearchResultItem[] }) {
  if (refs.length === 0) return null;
  return (
    <span className="inline-flex gap-1 ml-1.5 align-middle">
      {refs.map((n) => {
        const src = sources[n - 1];
        if (!src?.url) return null;
        return (
          <a
            key={n}
            href={src.url}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            title={`${src.title}（${src.source}）`}
            className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-md bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[10px] font-semibold text-[var(--text-secondary)] hover:text-[#18a999] hover:border-[#18a999]/40 transition-colors"
          >
            {n}
          </a>
        );
      })}
    </span>
  );
}

function SearchSummaryCard({ card, onOpen }: { card: PageArtifactCardData; onOpen: () => void }) {
  const sources = card.sources || [];
  const highlights = card.highlights || [];
  const time = formatTime(card.generatedAt);
  const domains = [...new Set(sources.map((s) => s.source).filter(Boolean))];

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className="group/card mt-3 w-full max-w-[600px] rounded-[20px] bg-[var(--bg-composer)] border border-[var(--border-subtle)] overflow-hidden cursor-pointer hover:border-[var(--border-strong)] transition-colors text-left"
    >
      <div className="px-5 pt-4 pb-3 space-y-3">
        <div className="flex items-center justify-between gap-3 text-[11px] text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#18a999]">
            <SearchGlyph />
            搜索总结
          </span>
          <span className="tabular-nums">
            {time}
            {sources.length > 0 ? ` · ${sources.length} 个来源` : ""}
          </span>
        </div>

        <div className="space-y-1">
          <h4 className="text-[16px] font-semibold leading-snug text-[var(--text-primary)]">{card.title}</h4>
          {card.lede && (
            <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">{card.lede}</p>
          )}
        </div>

        {highlights.length > 0 && (
          <ol className="space-y-2.5 pt-0.5">
            {highlights.map((h, idx) => (
              <li key={idx} className="flex gap-2.5">
                <span className="mt-[3px] shrink-0 w-[18px] h-[18px] rounded-full bg-[#18a999]/12 text-[#18a999] text-[10.5px] font-semibold flex items-center justify-center tabular-nums">
                  {idx + 1}
                </span>
                <div className="min-w-0 text-[13px] leading-relaxed">
                  <span className="font-medium text-[var(--text-primary)]">{h.title}</span>
                  <SourceRefs refs={h.sources} sources={sources} />
                  {h.detail && <div className="text-[12.5px] text-[var(--text-secondary)]">{h.detail}</div>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="px-5 py-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
          {domains.slice(0, 3).map((d) => (
            <span
              key={d}
              className="shrink-0 max-w-[140px] truncate px-2 py-0.5 rounded-full bg-[var(--bg-secondary)] text-[10.5px] text-[var(--text-muted)]"
            >
              {d}
            </span>
          ))}
          {domains.length > 3 && (
            <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">+{domains.length - 3}</span>
          )}
        </div>
        <span className="shrink-0 text-[11.5px] font-medium text-[var(--text-muted)] group-hover/card:text-[#18a999] transition-colors">
          查看全部 →
        </span>
      </div>
    </div>
  );
}

function SearchSummaryReader({ card }: { card: PageArtifactCardData }) {
  const sources = card.sources || [];
  const highlights = card.highlights || [];
  return (
    <div className="p-6 overflow-y-auto space-y-6 text-sm">
      {card.lede && (
        <p className="text-[14px] leading-relaxed text-[var(--text-primary)] px-4 py-3 rounded-2xl bg-[var(--bg-secondary)]">
          {card.lede}
        </p>
      )}

      {highlights.length > 0 && (
        <section className="space-y-3">
          <h4 className="text-xs font-semibold text-[var(--text-muted)]">要点</h4>
          <ol className="space-y-3">
            {highlights.map((h, idx) => (
              <li key={idx} className="flex gap-3">
                <span className="mt-0.5 shrink-0 w-5 h-5 rounded-full bg-[#18a999]/12 text-[#18a999] text-[11px] font-semibold flex items-center justify-center tabular-nums">
                  {idx + 1}
                </span>
                <div className="min-w-0 leading-relaxed">
                  <span className="text-[14px] font-medium text-[var(--text-primary)]">{h.title}</span>
                  <SourceRefs refs={h.sources} sources={sources} />
                  {h.detail && <div className="text-[13px] text-[var(--text-secondary)] mt-0.5">{h.detail}</div>}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {card.personaTake && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold text-[var(--text-muted)]">{card.personaName || "TA"} 的看法</h4>
          <div className="whitespace-pre-wrap leading-relaxed text-[13.5px] text-[var(--text-primary)]">
            {tidyPersonaTake(card.personaTake)}
          </div>
        </section>
      )}

      {sources.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold text-[var(--text-muted)]">来源（{sources.length}）</h4>
          <ol className="space-y-1.5">
            {sources.map((s, i) => (
              <li key={i}>
                <a
                  href={s.url || "#"}
                  target="_blank"
                  rel="noreferrer"
                  className="flex gap-3 p-3 rounded-xl hover:bg-[var(--bg-secondary)] transition-colors"
                >
                  <span className="shrink-0 w-5 text-[11px] font-semibold text-[var(--text-muted)] tabular-nums pt-0.5">
                    {i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-[var(--text-primary)] truncate">{s.title}</span>
                    <span className="block text-[11px] text-[#18a999] truncate">{s.source}</span>
                    {s.snippet && (
                      <span className="block text-[12px] text-[var(--text-secondary)] line-clamp-2 mt-0.5">{s.snippet}</span>
                    )}
                  </span>
                </a>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

/* ---------- 旧版「实时情报」卡片：把历史 Markdown 全文整理成可读版式 ---------- */

type LegacyBlock =
  | { type: "text"; text: string }
  | { type: "subhead"; text: string }
  | { type: "section"; num: string; text: string }
  | { type: "take"; text: string }
  | { type: "keywords"; text: string }
  | { type: "bullet"; text: string }
  | { type: "link"; url: string };

interface LegacyDoc {
  blocks: LegacyBlock[];
  lead: string;
  date: string;
  itemCount: number;
  sourceCount: number;
  author: string;
}

const LEGACY_SECTION_RE = /^(\d{1,2})\s*[｜|]\s*(.+)$/;
const LEGACY_ZH_SUBHEAD_RE = /^[（(]?[一二三四五六七八九十]{1,3}[)）、.．]\s*(.+)$/;
const LEGACY_NUM_SUBHEAD_RE = /^(\d{1,2})\s*[.．、]\s*(.+)$/;
const LEGACY_SKIP_LABELS = new Set(["核心整理内容", "今日重点", "实时情报清单"]);

function cleanLegacyLine(line: string): string {
  return line
    .replace(/^#{1,6}\s*/, "")
    .replace(/^>\s*/, "")
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/（由[^）]*）/g, "")
    .trim();
}

function legacyTitle(title: string): string {
  return title.replace(/\s*·\s*实时情报清单$/, "");
}

function legacyDate(card: PageArtifactCardData): string {
  if (card.generatedAt) return formatTime(card.generatedAt);
  const detail = card.metrics?.find((m) => /更新于/.test(m.detail))?.detail || "";
  const fromMetric = detail.match(/更新于\s*([0-9]{1,2}\/[0-9]{1,2}(?:\s+[0-9]{1,2}:[0-9]{2})?)/);
  if (fromMetric) return fromMetric[1];
  const raw = card.fullContent || card.subtitle || "";
  const fromText = raw.match(/20\d{2}\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  return fromText ? `${fromText[1]}/${fromText[2]}` : "";
}

/** 把旧卡的 Markdown 全文拆成小标题 / 编号条目 / 锐评 / 关键词 / 列表，并去掉流式重复与元信息 */
export function parseLegacyDoc(card: PageArtifactCardData): LegacyDoc {
  const raw = card.fullContent || card.subtitle || "";
  const authorText = `${card.fullContent || ""}\n${card.subtitle || ""}`;
  const author = authorText.match(/由\s*([^\s（），。]{1,12})\s*结合实时信息/)?.[1] || "";
  const sourceCount = Number(card.metrics?.find((m) => m.label === "实时来源")?.value) || 0;
  const titleVariants = new Set([card.title, legacyTitle(card.title)].filter(Boolean));
  const seen = new Set<string>();
  const blocks: LegacyBlock[] = [];
  let itemCount = 0;

  const push = (block: LegacyBlock) => {
    // 流式快照会留下「上一段是下一段的截断前缀」的残句，保留完整的那一段
    if (block.type === "text") {
      const last = blocks[blocks.length - 1];
      if (last?.type === "text" && last.text.length >= 8) {
        if (block.text.startsWith(last.text)) {
          blocks[blocks.length - 1] = block;
          seen.add(`text:${block.text}`);
          return;
        }
        if (last.text.startsWith(block.text)) return;
      }
    }
    const key =
      block.type === "section"
        ? `section:${block.num}:${block.text}`
        : block.type === "link"
          ? `link:${block.url}`
          : `${block.type}:${block.text}`;
    if (seen.has(key)) return;
    seen.add(key);
    blocks.push(block);
  };

  raw.split(/\r?\n/).forEach((rawLine) => {
    const line = cleanLegacyLine(rawLine);
    if (!line) return;
    if (titleVariants.has(line)) return;
    if (/^生成角色[：:]/.test(line)) return;
    if (/^[-—–_]{3,}$/.test(line)) return;
    if (/^\d{1,2}$/.test(line)) return;
    if (/^\d{1,2}\s*月\s*\d{1,2}\s*日\s*·/.test(line)) return;
    if (LEGACY_SKIP_LABELS.has(line)) return;

    if (/^关键词[：:]/.test(line)) {
      push({ type: "keywords", text: line.replace(/^关键词[：:]\s*/, "") });
      return;
    }
    if (/^我的锐评[：:]/.test(line)) {
      push({ type: "take", text: line.replace(/^我的锐评[：:]\s*/, "") });
      return;
    }
    const link = line.match(/^链接[：:]\s*(https?:\/\/\S+)/) || line.match(/^(https?:\/\/\S+)$/);
    if (link) {
      push({ type: "link", url: link[1] });
      return;
    }
    const section = line.match(LEGACY_SECTION_RE);
    if (section) {
      itemCount += 1;
      push({ type: "section", num: section[1], text: section[2].trim() });
      return;
    }
    if (/^[-•·]\s+/.test(line)) {
      push({ type: "bullet", text: line.replace(/^[-•·]\s+/, "") });
      return;
    }
    const zhSubhead = line.match(LEGACY_ZH_SUBHEAD_RE);
    if (zhSubhead) {
      push({ type: "subhead", text: zhSubhead[1].trim() });
      return;
    }
    const numSubhead = line.match(LEGACY_NUM_SUBHEAD_RE);
    if (numSubhead) {
      push({ type: "subhead", text: numSubhead[2].trim() });
      return;
    }
    push({ type: "text", text: line });
  });

  const texts = blocks.filter((b): b is Extract<LegacyBlock, { type: "text" }> => b.type === "text");
  let lead = texts[0]?.text || "";
  if (texts[1] && lead.length < 80) lead = `${lead} ${texts[1].text}`;
  if (!lead) lead = blocks.find((b) => b.type === "section")?.text || "";
  if (!lead) {
    lead = raw
      .split(/\r?\n/)
      .map(cleanLegacyLine)
      .filter((l) => l && !titleVariants.has(l))
      .join(" ");
  }

  return { blocks, lead, date: legacyDate(card), itemCount, sourceCount, author };
}

function legacyMetaLine(doc: LegacyDoc): string {
  return [
    doc.date,
    doc.itemCount > 0 ? `${doc.itemCount} 条情报` : "",
    doc.sourceCount > 0 ? `${doc.sourceCount} 个来源` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 旧版卡片（历史消息里存的）：标题 + 干净导语 + 情报条数 / 来源，展开后按条目阅读 */
function LegacyCard({ card, onOpen }: { card: PageArtifactCardData; onOpen: () => void }) {
  const doc = useMemo(() => parseLegacyDoc(card), [card]);
  const meta = [doc.date, doc.itemCount > 0 ? `${doc.itemCount} 条情报` : ""].filter(Boolean).join(" · ");

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className="group/card mt-3 w-full max-w-[600px] rounded-[20px] bg-[var(--bg-composer)] border border-[var(--border-subtle)] overflow-hidden cursor-pointer text-left hover:border-[var(--border-strong)] hover:shadow-[0_12px_32px_-22px_rgba(0,0,0,0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#18a999]/35 transition-[border-color,box-shadow]"
    >
      <div className="px-5 pt-4 pb-3 space-y-2.5">
        <div className="flex items-center justify-between gap-3 text-[11px] text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#18a999]">
            <DocGlyph />
            实时情报
          </span>
          {meta && <span className="tabular-nums">{meta}</span>}
        </div>

        <div className="space-y-1">
          <h4 className="text-[15px] font-semibold leading-snug text-[var(--text-primary)]">
            {legacyTitle(card.title)}
          </h4>
          {doc.lead && (
            <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)] line-clamp-2">{doc.lead}</p>
          )}
        </div>
      </div>

      <div className="px-5 py-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3">
        <span className="min-w-0 truncate text-[10.5px] text-[var(--text-muted)]">
          {doc.author ? `${doc.author} 整理` : "实时情报清单"}
          {doc.sourceCount > 0 ? ` · ${doc.sourceCount} 个来源` : ""}
        </span>
        <span className="shrink-0 text-[11.5px] font-medium text-[var(--text-muted)] group-hover/card:text-[#18a999] transition-colors">
          查看全部 →
        </span>
      </div>
    </div>
  );
}

function LegacyReader({ card }: { card: PageArtifactCardData }) {
  const doc = useMemo(() => parseLegacyDoc(card), [card]);
  const meta = legacyMetaLine(doc);

  return (
    <div className="px-6 py-5 overflow-y-auto">
      {meta && (
        <div className="mb-4 inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
          <DocGlyph />
          <span className="tabular-nums">{meta}</span>
        </div>
      )}
      <div className="space-y-2.5">
        {doc.blocks.map((b, i) => {
          if (b.type === "section") {
            return (
              <div key={i} className="flex gap-3 pt-2.5 first:pt-0">
                <span className="mt-0.5 shrink-0 inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-md bg-[#18a999]/12 text-[#18a999] text-[10.5px] font-semibold tabular-nums">
                  {b.num}
                </span>
                <h4 className="text-[13.5px] font-semibold leading-relaxed text-[var(--text-primary)]">{b.text}</h4>
              </div>
            );
          }
          if (b.type === "subhead") {
            return (
              <h4 key={i} className="pt-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                {b.text}
              </h4>
            );
          }
          if (b.type === "take") {
            return (
              <div
                key={i}
                className="flex gap-2.5 rounded-xl border-l-2 border-[#18a999]/55 bg-[#18a999]/[0.06] px-3.5 py-2.5"
              >
                <span className="shrink-0 pt-0.5 text-[10.5px] font-semibold text-[#18a999]">锐评</span>
                <p className="text-[13px] leading-relaxed text-[var(--text-primary)]">{b.text}</p>
              </div>
            );
          }
          if (b.type === "link") {
            let host = "";
            try {
              host = new URL(b.url).hostname.replace(/^www\./, "");
            } catch {
              host = "";
            }
            return (
              <a
                key={i}
                href={b.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex w-fit items-center gap-1 rounded-md bg-[#18a999]/8 px-2 py-1 text-[11px] font-medium text-[#18a999] hover:bg-[#18a999]/15 transition-colors"
              >
                查看原文{host ? ` · ${host}` : ""} ↗
              </a>
            );
          }
          if (b.type === "keywords") {
            const chips = b.text
              .split(/[、,，/]/)
              .map((k) => k.trim())
              .filter(Boolean);
            return (
              <div key={i} className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] text-[var(--text-muted)]">关键词</span>
                {chips.map((k) => (
                  <span
                    key={k}
                    className="px-1.5 py-0.5 rounded-md bg-[var(--bg-secondary)] text-[10.5px] text-[var(--text-secondary)]"
                  >
                    {k}
                  </span>
                ))}
              </div>
            );
          }
          if (b.type === "bullet") {
            return (
              <div key={i} className="flex gap-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[var(--text-muted)]" />
                <span>{b.text}</span>
              </div>
            );
          }
          return (
            <p key={i} className="text-[13px] leading-[1.8] text-[var(--text-secondary)]">
              {b.text}
            </p>
          );
        })}
      </div>
    </div>
  );
}

function PageArtifactCard({ card }: PageArtifactCardProps) {
  const [openReader, setOpenReader] = useState(false);
  const isSearch = card.kind === "search";

  useEffect(() => {
    if (!openReader) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenReader(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openReader]);

  const sourceCount = card.sources?.length || 0;
  const time = formatTime(card.generatedAt);

  return (
    <>
      {isSearch ? (
        <SearchSummaryCard card={card} onOpen={() => setOpenReader(true)} />
      ) : (
        <LegacyCard card={card} onOpen={() => setOpenReader(true)} />
      )}

      {/* 挂到 body 上：消息行带入场动画（transform），放在里面的 fixed 浮层会被困在气泡范围内 */}
      {openReader && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 animate-fade-in"
          onClick={() => setOpenReader(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={card.title}
            className="w-full max-w-2xl max-h-[84vh] rounded-3xl bg-[var(--bg-composer)] border border-[var(--border-strong)] shadow-2xl flex flex-col overflow-hidden animate-popover-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <h3 className="text-[16px] font-semibold text-[var(--text-primary)] leading-snug">
                  {isSearch ? card.title : legacyTitle(card.title)}
                </h3>
                {isSearch && (
                  <p className="text-[11.5px] text-[var(--text-muted)]">
                    搜索总结
                    {card.personaName ? ` · ${card.personaName}` : ""}
                    {time ? ` · ${time}` : ""}
                    {sourceCount > 0 ? ` · ${sourceCount} 个来源` : ""}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setOpenReader(false)}
                aria-label="关闭"
                className="shrink-0 w-8 h-8 rounded-full hover:bg-[var(--bg-secondary)] flex items-center justify-center text-xs text-[var(--text-secondary)]"
              >
                ✕
              </button>
            </div>
            {isSearch ? <SearchSummaryReader card={card} /> : <LegacyReader card={card} />}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

export default memo(PageArtifactCard);
