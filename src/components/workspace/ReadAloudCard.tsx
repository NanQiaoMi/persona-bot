"use client";

import {
  RATES,
  personaReadAloud,
  pickVoice,
  readAloudSupported,
  setAllowOnlineVoices,
  setPersonaReadAloud,
  toggleReading,
  usableVoices,
  voiceAccent,
} from "@/lib/ui/read-aloud";
import { useReadAloudPrefs, useReadingId, useVoices } from "./hooks/useReadAloud";
import { cardClass, inputClass, secondaryClass } from "./panel-styles";

const checkboxClass = "h-4 w-4 shrink-0 accent-[#18a999] cursor-pointer";

/** 资料库「情绪」页里的朗读设置：每个角色一份，只存在这台设备上 */
export default function ReadAloudCard({ slug, personaName }: { slug: string; personaName: string }) {
  const prefs = useReadAloudPrefs();
  const voices = useVoices();
  const sampleId = `sample:${slug}`;
  const sampling = useReadingId() === sampleId;
  const mine = personaReadAloud(prefs, slug);
  const usable = usableVoices(voices, prefs.allowOnline);
  const voice = pickVoice(voices, prefs, slug);
  const hasOnline = usableVoices(voices, true).some((v) => !v.localService);

  return (
    <div className={cardClass}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">朗读</span>
        <span className="text-[10.5px] text-[var(--text-muted)]">只在这台设备上生效</span>
      </div>

      {!voice && (
        <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
          {readAloudSupported()
            ? "没有找到本机中文声音，暂时读不了。可以在系统设置的朗读或辅助功能里下载一个中文声音，再刷新页面。"
            : "这个浏览器不支持朗读。"}
        </p>
      )}

      {voice && (
        <>
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="block text-[11.5px] text-[var(--text-primary)]">自动朗读新消息</span>
              <span className="block text-[10.5px] text-[var(--text-muted)]">
                聊天开着时，收到就读；群聊里也算
              </span>
            </span>
            <input
              type="checkbox"
              checked={mine.auto}
              onChange={(e) => setPersonaReadAloud(slug, { auto: e.target.checked })}
              className={checkboxClass}
            />
          </label>

          <div className="flex items-center gap-2">
            <select
              aria-label="声音"
              value={voice.voiceURI}
              onChange={(e) => setPersonaReadAloud(slug, { voice: e.target.value })}
              className={inputClass}
            >
              {usable.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {`${v.name} · ${voiceAccent(v)}${v.localService ? "" : " · 需联网"}`}
                </option>
              ))}
            </select>
            <select
              aria-label="语速"
              value={mine.rate}
              onChange={(e) => setPersonaReadAloud(slug, { rate: Number(e.target.value) })}
              className={`${inputClass} !w-auto shrink-0`}
            >
              {RATES.map((r) => (
                <option key={r} value={r}>
                  {r} 倍速
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => toggleReading(sampleId, slug, `你好，我是${personaName}。以后我就用这个声音说话。`)}
              className={`${secondaryClass} shrink-0`}
            >
              {sampling ? "停止" : "试听"}
            </button>
          </div>
        </>
      )}

      {(hasOnline || prefs.allowOnline) && (
        <label className="flex cursor-pointer items-start justify-between gap-3">
          <span className="min-w-0">
            <span className="block text-[11.5px] text-[var(--text-primary)]">也列出需要联网的声音</span>
            <span className="block text-[10.5px] leading-relaxed text-[var(--text-muted)]">
              用这类声音时，读到的聊天内容会发给浏览器厂商。对所有角色生效
            </span>
          </span>
          <input
            type="checkbox"
            checked={prefs.allowOnline}
            onChange={(e) => setAllowOnlineVoices(e.target.checked)}
            className={checkboxClass}
          />
        </label>
      )}
    </div>
  );
}
