"use client";

import { useEffect, useRef, useState } from "react";
import type { CompactBatch, CompactEstimate } from "@/lib/media/compact-media";
import { buttonClass, formatSize } from "./MediaCleanupPanel";

type Phase = "idle" | "estimating" | "ready" | "running" | "stopping";

async function call(init?: RequestInit) {
  const res = await fetch("/api/media/compact", { cache: "no-store", ...init });
  const data = await res.json();
  if (!data.success) throw new Error(data.error);
  return data;
}

/** 「压缩已有图片」：先估算，你点了才开始；一批一批做，随时能停，之后接着做 */
export default function MediaCompactSection({ onChanged }: { onChanged: () => Promise<void> }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [estimate, setEstimate] = useState<CompactEstimate | null>(null);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");
  const stop = useRef(false);

  // 关掉设置就停在当前这批
  useEffect(() => {
    stop.current = false;
    return () => {
      stop.current = true;
    };
  }, []);

  const handleEstimate = async () => {
    setPhase("estimating");
    setMessage("");
    try {
      const data = await call();
      setEstimate(data.estimate);
      setPhase(data.estimate.count ? "ready" : "idle");
      if (!data.estimate.count) setMessage("没有需要压缩的图片。");
    } catch (err) {
      setMessage(err instanceof Error && err.message ? err.message : "估算失败，请稍后重试");
      setPhase("idle");
    }
  };

  const handleRun = async () => {
    stop.current = false;
    setPhase("running");
    setProgress(0);
    setMessage("");
    const sum = { done: 0, kept: 0, savedBytes: 0 };
    let after: string | null = "";
    let failure = "";
    try {
      while (after !== null && !stop.current) {
        const { batch }: { batch: CompactBatch } = await call({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ after }),
        });
        sum.done += batch.done;
        sum.kept += batch.kept;
        sum.savedBytes += batch.savedBytes;
        after = batch.next;
        setProgress(sum.done + sum.kept);
      }
    } catch (err) {
      failure = err instanceof Error && err.message ? err.message : "连不上本机服务，可以再点一次接着做";
    }
    const result = [
      failure || (after === null ? "压缩完成。" : "已停下，下次可以接着做。"),
      sum.done ? `压缩了 ${sum.done} 张，原图到期删除后共省下 ${formatSize(sum.savedBytes)}。` : "",
      sum.kept ? `${sum.kept} 张压不小或核对不上，保持原样。` : "",
    ];
    setMessage(result.join(""));
    setEstimate(null);
    setPhase("idle");
    await onChanged();
  };

  const running = phase === "running" || phase === "stopping";
  return (
    <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
      <p className="text-[var(--text-secondary)] leading-relaxed">
        新生成的图片会自动存成更小的格式。以前的图片可以在这里压缩，聊天和朋友圈里照常显示。
      </p>
      {estimate && phase === "ready" && (
        <p className="text-[var(--text-secondary)] leading-relaxed">
          有 {estimate.count} 张可以压缩，约能从 {formatSize(estimate.bytes)} 减到 {formatSize(estimate.estimatedBytes)}
          （按几张试压推算）。原图会留 7 天，可以换回；这 7 天里会先多占用约 {formatSize(estimate.estimatedBytes)}。你发的照片不会动。
        </p>
      )}
      <p role="status" className="text-[var(--text-secondary)] empty:hidden">
        {running && estimate ? `正在压缩 ${progress} / ${estimate.count} 张，关掉设置会停下` : message}
      </p>
      {running ? (
        <button
          type="button"
          disabled={phase === "stopping"}
          onClick={() => {
            stop.current = true;
            setPhase("stopping");
          }}
          className={buttonClass}
        >
          {phase === "stopping" ? "正在停下…" : "停下"}
        </button>
      ) : phase === "ready" ? (
        <button type="button" onClick={() => void handleRun()} className={buttonClass}>
          开始压缩
        </button>
      ) : (
        <button type="button" disabled={phase === "estimating"} onClick={() => void handleEstimate()} className={buttonClass}>
          {phase === "estimating" ? "正在估算…" : "压缩已有图片：先看看能省多少"}
        </button>
      )}
    </div>
  );
}
