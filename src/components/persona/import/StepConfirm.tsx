"use client";

import type { ChatFormat } from "@/lib/parsers";
import {
  IMPORT_FORMAT_OPTIONS,
  LOW_SAMPLE_THRESHOLD,
  analyzeImportParticipants,
  getFormatLabel,
} from "@/lib/persona/import-wizard";
import type { ParseApiResponse } from "./types";

interface StepConfirmProps {
  mode?: "create" | "append";
  appendPersonaName?: string;
  parseResult: ParseApiResponse;
  selectedFormat: ChatFormat;
  reparsing: boolean;
  targetName: string;
  selfName: string;
  personaName: string;
  basicInfo: string;
  startDate: string;
  endDate: string;
  error: string;
  onChangeFormat: (format: ChatFormat) => void;
  onSelectTarget: (name: string) => void;
  onSelectSelf: (name: string) => void;
  onChangePersonaName: (name: string) => void;
  onChangeBasicInfo: (info: string) => void;
  onChangeStartDate: (value: string) => void;
  onChangeEndDate: (value: string) => void;
  onBack: () => void;
  onStartDistill: () => void;
}

function toDateInputValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export default function StepConfirm({
  mode = "create",
  appendPersonaName,
  parseResult,
  selectedFormat,
  reparsing,
  targetName,
  selfName,
  personaName,
  basicInfo,
  startDate,
  endDate,
  error,
  onChangeFormat,
  onSelectTarget,
  onSelectSelf,
  onChangePersonaName,
  onChangeBasicInfo,
  onChangeStartDate,
  onChangeEndDate,
  onBack,
  onStartDistill,
}: StepConfirmProps) {
  const { isGroupChat, targetTextCount, isLowSample } = analyzeImportParticipants(
    parseResult.participants,
    targetName
  );
  const startText = toDateInputValue(parseResult.dateRange.start);
  const endText = toDateInputValue(parseResult.dateRange.end);
  const hasDateRange = Boolean(startText || endText);

  return (
    <div className="space-y-4">
      {/* 格式与时间跨度 */}
      <div className="p-3.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="text-xs text-[var(--text-secondary)]">
            共解析{" "}
            <span className="font-semibold text-[var(--text-primary)]">
              {parseResult.totalCount}
            </span>{" "}
            条消息
            {hasDateRange ? ` · ${startText} ~ ${endText}` : " · 未检测到日期"}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-[var(--text-muted)] shrink-0">
              格式
            </span>
            <select
              aria-label="聊天记录格式"
              disabled={reparsing}
              value={selectedFormat}
              onChange={(e) => onChangeFormat(e.target.value as ChatFormat)}
              className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-emerald)]"
            >
              {!IMPORT_FORMAT_OPTIONS.some((o) => o.value === selectedFormat) && (
                <option value={selectedFormat}>
                  {getFormatLabel(selectedFormat)}
                </option>
              )}
              {IMPORT_FORMAT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {hasDateRange && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                只学这个日期之后（可选）
              </label>
              <input
                type="date"
                value={startDate}
                min={startText || undefined}
                max={endDate || endText || undefined}
                onChange={(e) => onChangeStartDate(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-emerald)]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                只学这个日期之前（可选）
              </label>
              <input
                type="date"
                value={endDate}
                min={startDate || startText || undefined}
                max={endText || undefined}
                onChange={(e) => onChangeEndDate(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-emerald)]"
              />
            </div>
          </div>
        )}
      </div>

      {/* 群聊 / 样本偏少 / 解析提示 */}
      {isGroupChat && (
        <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-700 dark:text-sky-300 text-xs">
          检测到 {parseResult.participants.length} 位发言人——这是群聊，只会学习你选中的「TA」一个人。
        </div>
      )}

      {isLowSample && (
        <div className="p-3 rounded-xl bg-amber-500/12 border border-amber-500/35 text-amber-700 dark:text-amber-300 text-xs">
          样本偏少：TA 只有 {targetTextCount} 条文字发言（建议至少 {LOW_SAMPLE_THRESHOLD} 条），像度会打折。
        </div>
      )}

      {parseResult.warnings.length > 0 && (
        <div className="p-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] space-y-0.5">
          {parseResult.warnings.map((w, idx) => (
            <div key={`${w}-${idx}`}>• {w}</div>
          ))}
        </div>
      )}

      {/* 参与者列表 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-[var(--text-secondary)]">
            请确认「TA 是谁」和「我是谁」
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            TA：{targetName || "未选择"} · 我：{selfName || "自动"}
          </span>
        </div>

        <div className="max-h-60 overflow-y-auto space-y-2 pr-0.5">
          {parseResult.participants.map((p) => {
            const isTarget = p.name === targetName;
            const isSelf = p.name === selfName;
            return (
              <div
                key={p.name}
                className={`p-3 rounded-xl border transition-all ${
                  isTarget
                    ? "border-[var(--accent-emerald)] bg-emerald-500/8"
                    : isSelf
                      ? "border-sky-500/40 bg-sky-500/5"
                      : "border-[var(--border-subtle)] bg-[var(--bg-primary)]"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-[var(--text-primary)] break-all">
                      {p.name}
                    </span>
                    <span className="ml-2 text-[11px] text-[var(--text-muted)]">
                      {p.textCount} 条文本 / 共 {p.count} 条
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onSelectTarget(p.name)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-all ${
                        isTarget
                          ? "border-[var(--accent-emerald)] bg-[var(--accent-emerald)] text-slate-950"
                          : "border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {isTarget ? "✓ TA" : "设为 TA"}
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectSelf(p.name)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-all ${
                        isSelf
                          ? "border-sky-500 bg-sky-500 text-white"
                          : "border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {isSelf ? "✓ 我" : "设为我"}
                    </button>
                  </div>
                </div>

                {p.samples.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {p.samples.slice(0, 3).map((sample, idx) => (
                      <div
                        key={idx}
                        className="text-[11px] text-[var(--text-secondary)] truncate pl-2 border-l-2 border-[var(--border-subtle)]"
                      >
                        {sample}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 角色名称与关系简述（新建模式）或追加提示（补充模式） */}
      {mode === "append" ? (
        <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)]">
          将增量合并到角色「
          <span className="font-semibold text-[var(--text-primary)]">
            {appendPersonaName}
          </span>
          」的语料库中；开始前会自动创建一份备份快照，随时可一键回滚。
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-[var(--text-secondary)] mb-1">
              创建后的角色昵称 *
            </label>
            <input
              type="text"
              value={personaName}
              onChange={(e) => onChangePersonaName(e.target.value)}
              placeholder="默认取 TA 的昵称"
              className="w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-emerald)]"
            />
          </div>
          <div>
            <label className="block text-xs text-[var(--text-secondary)] mb-1">
              你们的关系简述（可选）
            </label>
            <input
              type="text"
              value={basicInfo}
              onChange={(e) => onChangeBasicInfo(e.target.value)}
              placeholder="例如：大学室友 / 深夜搭子"
              className="w-full px-3 py-2 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-emerald)]"
            />
          </div>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/30 text-rose-500 dark:text-rose-300 text-xs">
          {error}
        </div>
      )}

      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2.5 rounded-xl bg-[var(--bg-tertiary)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-all"
        >
          上一步
        </button>
        <button
          type="button"
          disabled={
            reparsing ||
            !targetName ||
            (mode === "create" && !personaName.trim())
          }
          onClick={onStartDistill}
          className="flex-1 py-2.5 px-4 rounded-xl bg-[var(--accent-emerald)] hover:opacity-95 disabled:opacity-45 text-slate-950 font-semibold text-xs sm:text-sm transition-all"
        >
          {reparsing
            ? "正在重新解析..."
            : mode === "append"
              ? "开始增量补充"
              : "开始蒸馏人物灵魂"}
        </button>
      </div>
    </div>
  );
}
