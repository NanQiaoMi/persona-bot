"use client";

import { useEffect, useRef, useState } from "react";
import type { ChatFormat } from "@/lib/parsers";
import {
  parseSseEvents,
  pickDefaultParticipants,
  resolveSelfAfterTargetChange,
} from "@/lib/persona/import-wizard";
import StepConfirm from "./StepConfirm";
import StepDistill from "./StepDistill";
import StepSource from "./StepSource";
import type {
  AppendWizardContext,
  DistillDonePayload,
  DistillStageItem,
  ParseApiResponse,
  WizardStep,
} from "./types";

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

interface ImportChatWizardProps {
  variant?: "modal" | "embedded";
  mode?: "create" | "append";
  appendContext?: AppendWizardContext;
  onClose?: () => void;
  onSuccess?: (result: { slug: string; name: string }) => void;
}

const STEPS: Array<{ id: WizardStep; label: string }> = [
  { id: "source", label: "1. 导入记录" },
  { id: "confirm", label: "2. 确认双方" },
  { id: "distill", label: "3. 蒸馏灵魂" },
];

export default function ImportChatWizard({
  variant = "modal",
  mode = "create",
  appendContext,
  onClose,
  onSuccess,
}: ImportChatWizardProps) {
  const [step, setStep] = useState<WizardStep>("source");

  // Step 1
  const [filename, setFilename] = useState("");
  const [rawText, setRawText] = useState("");
  const [parsing, setParsing] = useState(false);
  const [sourceError, setSourceError] = useState("");

  // Step 2
  const [parseResult, setParseResult] = useState<ParseApiResponse | null>(null);
  const [selectedFormat, setSelectedFormat] = useState<ChatFormat>("wechat-block");
  const [reparsing, setReparsing] = useState(false);
  const [targetName, setTargetName] = useState("");
  const [selfName, setSelfName] = useState("");
  const [personaName, setPersonaName] = useState("");
  const [personaNameEdited, setPersonaNameEdited] = useState(false);
  const [basicInfo, setBasicInfo] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [confirmError, setConfirmError] = useState("");

  // Step 3
  const [stages, setStages] = useState<DistillStageItem[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [distillRunning, setDistillRunning] = useState(false);
  const [distillError, setDistillError] = useState("");
  const [donePayload, setDonePayload] = useState<DistillDonePayload | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleSelectFile = async (file: File) => {
    if (file.size > MAX_UPLOAD_BYTES) {
      setSourceError("文件超过 20MB，请先裁剪聊天记录再导入");
      return;
    }
    setSourceError("");
    setFilename(file.name);
    const text = await file.text();
    setRawText(text);
  };

  const requestParse = async (forceFormat?: ChatFormat): Promise<ParseApiResponse | null> => {
    const res = await fetch("/api/persona/parse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: rawText,
        filename: filename || undefined,
        forceFormat,
      }),
    });
    const data = (await res.json()) as ParseApiResponse;
    if (!res.ok || !data.success) {
      throw new Error(data.error || "没有解析出聊天消息，请确认导出格式");
    }
    return data;
  };

  const applyParseResult = (data: ParseApiResponse, isFormatOverride: boolean) => {
    setParseResult(data);
    setSelectedFormat(data.format);
    const defaults = pickDefaultParticipants(data.participants);
    let nextTarget = defaults.targetName;
    let nextSelf = defaults.selfName;

    if (mode === "append" && appendContext?.defaultTargetName) {
      const wanted = appendContext.defaultTargetName.trim().toLowerCase();
      const matched = data.participants.find(
        (p) => p.name.trim().toLowerCase() === wanted
      );
      if (matched) {
        nextTarget = matched.name;
        nextSelf = resolveSelfAfterTargetChange(
          data.participants,
          matched.name,
          defaults.selfName
        );
      }
    }

    setTargetName(nextTarget);
    setSelfName(nextSelf);
    if (mode === "append" && appendContext) {
      setPersonaName(appendContext.personaName);
      setPersonaNameEdited(true);
    } else if (!personaNameEdited || !isFormatOverride) {
      setPersonaName(nextTarget);
      setPersonaNameEdited(false);
    }
    if (!isFormatOverride) {
      setStartDate("");
      setEndDate("");
    }
  };

  const handleInitialParse = async () => {
    if (!rawText.trim()) {
      setSourceError("请选择聊天记录文件或直接粘贴内容");
      return;
    }
    setParsing(true);
    setSourceError("");
    try {
      const data = await requestParse();
      if (!data) return;
      applyParseResult(data, false);
      setConfirmError("");
      setStep("confirm");
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : "解析失败，请检查格式后重试");
    } finally {
      setParsing(false);
    }
  };

  const handleChangeFormat = async (nextFormat: ChatFormat) => {
    const prev = selectedFormat;
    setSelectedFormat(nextFormat);
    setReparsing(true);
    setConfirmError("");
    try {
      const data = await requestParse(nextFormat);
      if (!data) return;
      applyParseResult(data, true);
    } catch (err) {
      setSelectedFormat(prev);
      setConfirmError(
        err instanceof Error ? err.message : "按所选格式没有解析出消息，请尝试其他格式"
      );
    } finally {
      setReparsing(false);
    }
  };

  const handleSelectTarget = (name: string) => {
    setTargetName(name);
    if (parseResult) {
      setSelfName((current) => resolveSelfAfterTargetChange(parseResult.participants, name, current));
    }
    if (!personaNameEdited) {
      setPersonaName(name);
    }
  };

  const handleSelectSelf = (name: string) => {
    if (name === targetName) {
      setSelfName((current) => (current === name ? "" : current));
      setConfirmError("「TA」和「我」不能选同一个人");
      return;
    }
    setConfirmError("");
    setSelfName(name);
  };

  const runDistill = async () => {
    if (!targetName || (mode === "create" && !personaName.trim())) {
      setConfirmError("请先确认 TA 是谁并填写角色昵称");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setStep("distill");
    setStages([]);
    setWarnings([]);
    setDistillError("");
    setDonePayload(null);
    setDistillRunning(true);

    const endpoint =
      mode === "append" && appendContext
        ? `/api/personas/${encodeURIComponent(appendContext.slug)}/corpus`
        : "/api/persona/distill/stream";

    const payloadBody =
      mode === "append" && appendContext
        ? {
            chatLogText: rawText,
            targetSpeaker: targetName,
            selfName: selfName || undefined,
            chatLogFilenames: filename ? [filename] : undefined,
            forceFormat: selectedFormat !== "unknown" ? selectedFormat : undefined,
            dateRange:
              startDate || endDate
                ? { start: startDate || undefined, end: endDate || undefined }
                : undefined,
          }
        : {
            name: personaName.trim(),
            basicInfo: basicInfo.trim() || "通过真实聊天记录导入蒸馏的专属角色",
            chatLogText: rawText,
            targetSpeaker: targetName,
            selfName: selfName || undefined,
            chatLogFilenames: filename ? [filename] : undefined,
            forceFormat: selectedFormat !== "unknown" ? selectedFormat : undefined,
            dateRange:
              startDate || endDate
                ? { start: startDate || undefined, end: endDate || undefined }
                : undefined,
            ensureUniqueSlug: true,
          };

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify(payloadBody),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errBody?.error || "启动蒸馏失败，请稍后重试");
      }
      if (!res.body) {
        throw new Error("浏览器不支持读取流式响应");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let receivedDone = false;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSseEvents(buffer);
        buffer = parsed.rest;

        for (const evt of parsed.events) {
          let payload: unknown = null;
          try {
            payload = JSON.parse(evt.data);
          } catch {
            continue;
          }

          if (evt.event === "stage" && payload && typeof payload === "object") {
            const stage = payload as DistillStageItem;
            setStages((prev) => {
              const idx = prev.findIndex((item) => item.id === stage.id);
              if (idx === -1) return [...prev, stage];
              const next = [...prev];
              next[idx] = stage;
              return next;
            });
          } else if (evt.event === "warning" && payload && typeof payload === "object") {
            const msg = (payload as { message?: string }).message;
            if (msg) {
              setWarnings((prev) => (prev.includes(msg) ? prev : [...prev, msg]));
            }
          } else if (evt.event === "done" && payload && typeof payload === "object") {
            const doneData = payload as DistillDonePayload;
            receivedDone = true;
            setDonePayload(doneData);
            if (Array.isArray(doneData.stageLog) && doneData.stageLog.length > 0) {
              setStages(doneData.stageLog);
            }
            if (Array.isArray(doneData.warnings) && doneData.warnings.length > 0) {
              setWarnings((prev) => Array.from(new Set([...prev, ...doneData.warnings])));
            }
          } else if (evt.event === "error" && payload && typeof payload === "object") {
            const msg = (payload as { message?: string }).message;
            throw new Error(msg || "蒸馏过程失败，请重试");
          }
        }
      }

      if (!receivedDone && !controller.signal.aborted) {
        throw new Error("蒸馏连接意外中断，请点击重试");
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      setDistillError(err instanceof Error ? err.message : "蒸馏失败，请重试");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setDistillRunning(false);
    }
  };

  const handleCancelDistill = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setDistillRunning(false);
    setDistillError("");
    setStep("confirm");
  };

  const handleClose = () => {
    abortRef.current?.abort();
    onClose?.();
  };

  const handleFinish = () => {
    if (!donePayload) return;
    onSuccess?.({
      slug: donePayload.slug,
      name: donePayload.persona.name,
    });
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header + Step Indicator */}
      <div className="px-5 py-4 border-b border-[var(--border-subtle)] space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              {mode === "append" && appendContext
                ? `补充聊天记录 · ${appendContext.personaName}`
                : "导入聊天记录 · 蒸馏角色灵魂"}
            </h3>
            <p className="text-[11px] text-[var(--text-muted)]">
              {mode === "append"
                ? "自动去重合并并仅从新增片段提取记忆，开始前会创建备份快照"
                : "自动识别格式与说话人，实时展示蒸馏进度"}
            </p>
          </div>
          {variant === "modal" && onClose && (
            <button
              type="button"
              aria-label="关闭导入向导"
              onClick={handleClose}
              className="w-7 h-7 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center text-xs text-[var(--text-secondary)]"
            >
              ✕
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {STEPS.map((item) => {
            const active = step === item.id;
            const completed =
              (item.id === "source" && step !== "source") ||
              (item.id === "confirm" && step === "distill");
            return (
              <div
                key={item.id}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] text-center font-medium border transition-all ${
                  active
                    ? "border-[var(--accent-emerald)] bg-emerald-500/12 text-[var(--text-primary)]"
                    : completed
                      ? "border-emerald-500/30 bg-emerald-500/6 text-emerald-700 dark:text-emerald-300"
                      : "border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-muted)]"
                }`}
              >
                {item.label}
              </div>
            );
          })}
        </div>
      </div>

      {/* Body */}
      <div className="p-5 overflow-y-auto flex-1">
        {step === "source" && (
          <StepSource
            filename={filename}
            rawText={rawText}
            parsing={parsing}
            error={sourceError}
            onSelectFile={handleSelectFile}
            onChangeText={(text) => {
              setRawText(text);
              setSourceError("");
            }}
            onClearFile={() => {
              setFilename("");
              setRawText("");
              setSourceError("");
            }}
            onParse={handleInitialParse}
          />
        )}

        {step === "confirm" && parseResult && (
          <StepConfirm
            mode={mode}
            appendPersonaName={appendContext?.personaName}
            parseResult={parseResult}
            selectedFormat={selectedFormat}
            reparsing={reparsing}
            targetName={targetName}
            selfName={selfName}
            personaName={personaName}
            basicInfo={basicInfo}
            startDate={startDate}
            endDate={endDate}
            error={confirmError}
            onChangeFormat={handleChangeFormat}
            onSelectTarget={handleSelectTarget}
            onSelectSelf={handleSelectSelf}
            onChangePersonaName={(value) => {
              setPersonaName(value);
              setPersonaNameEdited(true);
            }}
            onChangeBasicInfo={setBasicInfo}
            onChangeStartDate={setStartDate}
            onChangeEndDate={setEndDate}
            onBack={() => setStep("source")}
            onStartDistill={runDistill}
          />
        )}

        {step === "distill" && (
          <StepDistill
            mode={mode}
            stages={stages}
            warnings={warnings}
            running={distillRunning}
            error={distillError}
            donePayload={donePayload}
            onCancel={handleCancelDistill}
            onBackToConfirm={() => setStep("confirm")}
            onRetry={runDistill}
            onFinish={handleFinish}
          />
        )}
      </div>
    </div>
  );
}
