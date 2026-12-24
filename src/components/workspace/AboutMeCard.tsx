"use client";

import { useEffect, useState } from "react";
import { ABOUT_ME_FIELDS, type AboutMe } from "@/lib/persona/about-me";
import { cardClass, errorClass, inputClass, linkClass, primaryClass, secondaryClass } from "./panel-styles";

/** 「关于我」：内容所有角色共用一份，能不能看到由每个角色自己的开关决定 */
export default function AboutMeCard({ slug, personaName }: { slug: string; personaName: string }) {
  const [aboutMe, setAboutMe] = useState<AboutMe | null>(null);
  const [draft, setDraft] = useState<AboutMe["info"] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const call = async (body?: object) => {
    setBusy(true);
    try {
      const res = await fetch("/api/about-me", {
        cache: "no-store",
        ...(body && { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.aboutMe) throw new Error(data?.error);
      setAboutMe(data.aboutMe);
      setError("");
      return true;
    } catch (err) {
      setError((err instanceof Error && err.message) || (body ? "没存上，请再试一次" : "没读出来"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let alive = true;
    fetch("/api/about-me", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => alive && (data?.aboutMe ? setAboutMe(data.aboutMe) : setError("没读出来")))
      .catch(() => alive && setError("没读出来"));
    return () => {
      alive = false;
    };
  }, []);

  const filled = ABOUT_ME_FIELDS.filter((f) => aboutMe?.info[f.key]);
  const shared = Boolean(aboutMe?.sharedWith.includes(slug));

  return (
    <div className={cardClass}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">关于我</span>
        {aboutMe && !draft && (
          <button type="button" onClick={() => setDraft(aboutMe.info)} className={linkClass}>
            {filled.length ? "修改" : "填写"}
          </button>
        )}
      </div>
      <p className="text-[10.5px] text-[var(--text-muted)] leading-relaxed">
        只写一次，所有角色共用这一份。默认谁都不知道，要在每个角色这里单独打开；只在单聊里用，群聊里不会提。
      </p>
      {draft ? (
        <div className="space-y-2">
          {ABOUT_ME_FIELDS.map((f) => (
            <label key={f.key} className="block text-[10.5px] text-[var(--text-secondary)] space-y-1">
              <span>{f.label}</span>
              <input
                className={inputClass}
                maxLength={f.max}
                placeholder={f.placeholder}
                value={draft[f.key] ?? ""}
                onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
              />
            </label>
          ))}
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (await call({ info: draft })) setDraft(null);
              }}
              className={primaryClass}
            >
              保存
            </button>
            <button type="button" onClick={() => setDraft(null)} className={secondaryClass}>
              取消
            </button>
          </div>
        </div>
      ) : (
        filled.length > 0 && (
          <dl className="space-y-1 text-[11px] text-[var(--text-secondary)]">
            {filled.map((f) => (
              <div key={f.key} className="break-words">
                <dt className="inline text-[var(--text-muted)]">{f.label}：</dt>
                <dd className="inline">{aboutMe?.info[f.key]}</dd>
              </div>
            ))}
          </dl>
        )
      )}
      {aboutMe && (
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-primary)] cursor-pointer">
          <input
            type="checkbox"
            className="accent-[#18a999]"
            checked={shared}
            disabled={busy}
            onChange={(e) => void call({ slug, shared: e.target.checked })}
          />
          让 {personaName} 知道
        </label>
      )}
      {error && (
        <p role="alert" className={errorClass}>
          {error}
        </p>
      )}
    </div>
  );
}
