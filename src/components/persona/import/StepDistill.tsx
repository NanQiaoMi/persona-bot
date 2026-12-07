"use client";

import { extractDistillDonePreview } from "@/lib/persona/import-wizard";
import type { DistillDonePayload, DistillStageItem } from "./types";

interface StepDistillProps {
  mode?: "create" | "append";
  stages: DistillStageItem[];
  warnings: string[];
  running: boolean;
  error: string;
  donePayload: DistillDonePayload | null;
  onCancel: () => void;
  onBackToConfirm: () => void;
  onRetry: () => void;
  onFinish: () => void;
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export default function StepDistill({
  mode = "create",
  stages,
  warnings,
  running,
  error,
  donePayload,
  onCancel,
  onBackToConfirm,
  onRetry,
  onFinish,
}: StepDistillProps) {
  const preview = donePayload ? extractDistillDonePreview(donePayload) : null;

  return (
    <div className="space-y-4">
      {/* 竖向阶段列表 */}
      <div className="space-y-2">
        {stages.length === 0 && running && (
          <div className="px-3.5 py-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-xs text-[var(--text-secondary)] flex items-center justify-between">
            <span>正在准备蒸馏任务...</span>
            <span className="animate-pulse">•••</span>
          </div>
        )}
        {stages.map((stage) => {
          const badge =
            stage.status === "done"
              ? "✓"
              : stage.status === "running"
                ? "•••"
                : stage.status === "failed"
                  ? "✕"
                  : "—";
          return (
            <div
              key={stage.id}
              className={`px-3.5 py-2.5 rounded-xl border text-xs transition-all ${
                stage.status === "done"
                  ? "border-emerald-500/35 bg-emerald-500/8 text-[var(--text-primary)]"
                  : stage.status === "running"
                    ? "border-[var(--accent-emerald)] bg-emerald-500/12 text-[var(--text-primary)]"
                    : stage.status === "failed"
                      ? "border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-300"
                      : "border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-muted)]"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{stage.label}</span>
                <div className="flex items-center gap-2 shrink-0 text-[11px] text-[var(--text-muted)]">
                  {stage.status !== "running" && stage.ms > 0 && (
                    <span>{formatMs(stage.ms)}</span>
                  )}
                  <span
                    className={
                      stage.status === "running" ? "animate-pulse font-bold" : "font-bold"
                    }
                  >
                    {badge}
                  </span>
                </div>
              </div>
              {stage.detail && (
                <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                  {stage.detail}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 过程提示 */}
      {warnings.length > 0 && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs space-y-1">
          {warnings.map((w, idx) => (
            <div key={`${w}-${idx}`}>• {w}</div>
          ))}
        </div>
      )}

      {/* 运行中：可取消 */}
      {running && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-[11px] text-[var(--text-muted)]">
            取消后会立即停止后续模型调用，不会保存半成品角色。
          </span>
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl bg-[var(--bg-tertiary)] hover:bg-rose-500/15 text-xs text-[var(--text-secondary)] hover:text-rose-500 shrink-0 transition-all"
          >
            取消蒸馏
          </button>
        </div>
      )}

      {/* 失败态：保留第 2 步选择，可返回或直接重试 */}
      {!running && error && (
        <div className="space-y-3">
          <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs">
            {error}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onBackToConfirm}
              className="px-4 py-2.5 rounded-xl bg-[var(--bg-tertiary)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              返回修改设置
            </button>
            <button
              type="button"
              onClick={onRetry}
              className="flex-1 py-2.5 px-4 rounded-xl bg-[var(--accent-emerald)] text-slate-950 font-semibold text-xs sm:text-sm"
            >
              重新蒸馏
            </button>
          </div>
        </div>
      )}

      {/* 完成预览 */}
      {!running && donePayload && preview && (
        <div className="space-y-3.5 pt-1">
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-1">
            <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              {mode === "append"
                ? `「${donePayload.persona.name}」聊天记录补充完成`
                : `「${donePayload.persona.name}」灵魂蒸馏完成`}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              {mode === "append"
                ? `新增 ${donePayload.addedTargetCount ?? 0} 条 TA 的发言，跳过 ${donePayload.duplicateCount ?? 0} 条重复${
                    donePayload.snapshot ? "，已自动创建回滚快照" : ""
                  }`
                : donePayload.chatStats
                  ? `共读取 ${donePayload.chatStats.totalCount} 条消息，提取了 ${donePayload.chatStats.targetCount} 条 TA 的发言`
                  : "已完成人格与记忆整理"}
              {donePayload.isLiveLLM ? " · 在线模型深度蒸馏" : " · 离线规则蒸馏"}
            </div>
          </div>

          {preview.catchphrases.length > 0 && (
            <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                识别出的口头禅
              </div>
              <div className="flex flex-wrap gap-1.5">
                {preview.catchphrases.map((phrase) => (
                  <span
                    key={phrase}
                    className="px-2 py-0.5 rounded-md bg-[var(--bg-tertiary)] text-[11px] text-[var(--text-primary)]"
                  >
                    「{phrase}」
                  </span>
                ))}
              </div>
            </div>
          )}

          {preview.memories.length > 0 && (
            <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                共同记忆预览
              </div>
              <ul className="space-y-1 text-[11px] text-[var(--text-secondary)]">
                {preview.memories.map((mem, idx) => (
                  <li key={idx} className="leading-relaxed">
                    • {mem}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {preview.fewShots.length > 0 && (
            <div className="p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] space-y-2">
              <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                真实对话示例
              </div>
              <div className="space-y-2">
                {preview.fewShots.map((shot, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[11px] space-y-1"
                  >
                    <div className="text-[var(--text-muted)]">我：{shot.user}</div>
                    <div className="text-[var(--text-primary)]">
                      {donePayload.persona.name}：{shot.assistant.replace(/\s*\[BURST\]\s*/g, " / ")}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={onFinish}
            className="w-full py-2.5 px-4 rounded-xl bg-[var(--accent-emerald)] hover:opacity-95 text-slate-950 font-semibold text-xs sm:text-sm transition-all"
          >
            {mode === "append"
              ? "完成并返回资料库"
              : `开始与「${donePayload.persona.name}」聊天`}
          </button>
        </div>
      )}
    </div>
  );
}
