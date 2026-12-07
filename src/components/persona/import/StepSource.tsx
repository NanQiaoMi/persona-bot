"use client";

import { useRef, useState } from "react";

interface StepSourceProps {
  filename: string;
  rawText: string;
  parsing: boolean;
  error: string;
  onSelectFile: (file: File) => void;
  onChangeText: (text: string) => void;
  onClearFile: () => void;
  onParse: () => void;
}

const SUPPORTED_FORMATS = [
  "微信导出 TXT（留痕 / WeChatMsg 分段或单行）",
  "微信导出 CSV（WeChatMsg 表格）",
  "QQ 导出 TXT",
  "iMessage 导出 TXT（imessage-exporter）",
  "Telegram JSON（result.json）",
  "通用 JSON / HTML 聊天记录",
  "纯文本「昵称: 内容」",
];

export default function StepSource({
  filename,
  rawText,
  parsing,
  error,
  onSelectFile,
  onChangeText,
  onClearFile,
  onParse,
}: StepSourceProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) onSelectFile(file);
  };

  return (
    <div className="space-y-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        onClick={() => fileInputRef.current?.click()}
        className={`p-5 rounded-xl border-2 border-dashed text-center cursor-pointer transition-all ${
          dragging
            ? "border-[var(--accent-emerald)] bg-emerald-500/10"
            : "border-[var(--border-strong)] hover:border-[var(--accent-emerald)]/60 bg-[var(--bg-primary)]/60"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".txt,.csv,.json,.html,.htm"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = "";
          }}
          className="hidden"
        />
        <div className="text-sm font-semibold text-[var(--text-primary)]">
          {filename ? `已选择：${filename}` : "点击或拖拽聊天记录文件到这里"}
        </div>
        <div className="mt-1 text-xs text-[var(--text-muted)]">
          支持 .txt / .csv / .json / .html（上限 20MB）
        </div>
        {filename && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClearFile();
            }}
            className="mt-2 inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] bg-[var(--bg-tertiary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            清除已选文件
          </button>
        )}
      </div>

      <div>
        <label className="block text-xs text-[var(--text-secondary)] mb-1.5">
          或直接粘贴聊天记录片段
        </label>
        <textarea
          value={rawText}
          onChange={(e) => onChangeText(e.target.value)}
          rows={5}
          placeholder={`2024-03-01 10:00:00 阿紫\n今天去看展吗？\n2024-03-01 10:02:00 小明\n去呀，几点？`}
          className="w-full p-3 rounded-xl bg-[var(--bg-primary)] border border-[var(--border-subtle)] text-xs font-mono leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-emerald)]"
        />
      </div>

      <div className="p-3 rounded-xl bg-[var(--bg-primary)]/80 border border-[var(--border-subtle)] space-y-1.5">
        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
          支持的格式
        </div>
        <div className="flex flex-wrap gap-1.5">
          {SUPPORTED_FORMATS.map((label) => (
            <span
              key={label}
              className="px-2 py-0.5 rounded-md bg-[var(--bg-tertiary)] text-[11px] text-[var(--text-secondary)]"
            >
              {label}
            </span>
          ))}
        </div>
        <div className="pt-1 text-[11px] text-[var(--text-muted)]">
          聊天记录只保存在本机，不会上传到任何第三方服务器。
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/30 text-rose-500 dark:text-rose-300 text-xs">
          {error}
        </div>
      )}

      <button
        type="button"
        disabled={parsing || !rawText.trim()}
        onClick={onParse}
        className="w-full py-2.5 px-4 rounded-xl bg-[var(--accent-emerald)] hover:opacity-95 disabled:opacity-45 text-slate-950 font-semibold text-xs sm:text-sm transition-all"
      >
        {parsing ? "正在识别格式与发言人..." : "下一步：识别双方与聊天记录"}
      </button>
    </div>
  );
}
