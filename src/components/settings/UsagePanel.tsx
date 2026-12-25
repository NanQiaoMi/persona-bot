"use client";

import { useEffect, useState } from "react";
import {
  BACKGROUND_TASKS,
  DAILY_MAX_CHOICES,
  DEFAULT_BACKGROUND_LIMITS,
  USAGE_PURPOSES,
  type BackgroundLimits,
  type UsageRow,
} from "@/lib/usage/types";

const RANGES = [
  { days: 1, label: "今天" },
  { days: 7, label: "7 天" },
  { days: 30, label: "30 天" },
];
const cardClass = "rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-3";

const tokensText = (n: number) =>
  n >= 10_000 ? `${(n / 10_000).toFixed(n >= 100_000 ? 0 : 1)} 万` : n.toLocaleString("zh-CN");

function total(rows: UsageRow[]) {
  const sum = (pick: (r: UsageRow) => number) => rows.reduce((n, r) => n + pick(r), 0);
  const textOk = sum((r) => r.textOk);
  return {
    calls: sum((r) => r.calls),
    failed: sum((r) => r.failed),
    images: sum((r) => r.images),
    tokens: sum((r) => r.tokens),
    estimated: rows.some((r) => r.estimated),
    avgSec: textOk ? sum((r) => r.textMs) / textOk / 1000 : null,
  };
}

function groupBy(rows: UsageRow[], key: "date" | "purpose") {
  const map = new Map<string, UsageRow[]>();
  for (const r of rows) map.set(r[key], [...(map.get(r[key]) ?? []), r]);
  return [...map].map(([id, list]) => ({ id, ...total(list) }));
}

/** 设置里的「用量」：只有次数、耗时和用量，没有聊天内容。后台开关随「保存配置」一起保存 */
export default function UsagePanel({
  limits = DEFAULT_BACKGROUND_LIMITS,
  onChange,
}: {
  limits?: BackgroundLimits;
  onChange: (next: BackgroundLimits) => void;
}) {
  const [days, setDays] = useState(7);
  const [view, setView] = useState<"purpose" | "date">("purpose");
  const [loaded, setLoaded] = useState<{ days: number; rows: UsageRow[] | null } | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/usage?days=${days}`, { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => alive && setLoaded({ days, rows: Array.isArray(data?.rows) ? data.rows : null }))
      .catch(() => alive && setLoaded({ days, rows: null }));
    return () => {
      alive = false;
    };
  }, [days]);

  const rows = loaded?.days === days ? loaded.rows : undefined;
  const all = total(rows ?? []);
  const groups = groupBy(rows ?? [], view).sort((a, b) =>
    view === "date" ? b.id.localeCompare(a.id) : b.calls - a.calls
  );
  const chip = (active: boolean) =>
    `rounded-full border px-2.5 py-1 text-[10.5px] focus-ring cursor-pointer ${
      active
        ? "border-[#1683FF] bg-[#1683FF]/12 text-[#1683FF] font-semibold"
        : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
    }`;

  return (
    <div className="space-y-3 text-[var(--text-secondary)] leading-relaxed">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="时间范围" className="flex gap-1.5">
          {RANGES.map((r) => (
            <button key={r.days} type="button" aria-pressed={days === r.days} onClick={() => setDays(r.days)} className={chip(days === r.days)}>
              {r.label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="查看方式" className="flex gap-1.5">
          <button type="button" aria-pressed={view === "purpose"} onClick={() => setView("purpose")} className={chip(view === "purpose")}>
            按用途
          </button>
          <button type="button" aria-pressed={view === "date"} onClick={() => setView("date")} className={chip(view === "date")}>
            按天
          </button>
        </div>
      </div>

      <div className={cardClass}>
        {!rows ? (
          <p className="text-[var(--text-muted)]">{rows === null ? "没读出来，请关掉设置再打开试试" : "读取中…"}</p>
        ) : rows.length === 0 ? (
          <p className="text-[var(--text-muted)]">这段时间还没有调用</p>
        ) : (
          <table className="w-full text-left tabular-nums">
            <thead className="text-[10.5px] text-[var(--text-muted)]">
              <tr>
                <th className="pb-1 font-normal">{view === "purpose" ? "用途" : "日期"}</th>
                <th className="pb-1 text-right font-normal">次数</th>
                <th className="pb-1 text-right font-normal">图片</th>
                <th className="pb-1 text-right font-normal">用量</th>
                <th className="pb-1 text-right font-normal">平均耗时</th>
              </tr>
            </thead>
            <tbody>
              {[...groups, { id: "合计", ...all }].map((g) => (
                <tr key={g.id} className="border-t border-[var(--border-subtle)] last:font-semibold last:text-[var(--text-primary)]">
                  <td className="py-1.5 pr-2">
                    {view === "purpose" && Object.hasOwn(USAGE_PURPOSES, g.id)
                      ? USAGE_PURPOSES[g.id as keyof typeof USAGE_PURPOSES]
                      : g.id}
                  </td>
                  <td className="py-1.5 text-right">
                    {g.calls}
                    {g.failed > 0 && <span className="text-rose-500">（失败 {g.failed}）</span>}
                  </td>
                  <td className="py-1.5 text-right">{g.images || "–"}</td>
                  <td className="py-1.5 text-right">{g.tokens ? `${g.estimated ? "约 " : ""}${tokensText(g.tokens)}` : "–"}</td>
                  <td className="py-1.5 text-right">{g.avgSec === null ? "–" : `${g.avgSec.toFixed(1)} 秒`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="text-[10.5px] text-[var(--text-muted)]">
        用量的单位是 token，大约一个汉字算 1。带「约」的是按字数估算的，因为模型服务没有返回。平均耗时只算文字回复。只记次数和用量，不记聊天内容，保留
        30 天，只存在本机。
      </p>

      <div className={`${cardClass} space-y-3`}>
        <div className="font-medium text-[var(--text-primary)]">后台自动调用</div>
        {BACKGROUND_TASKS.map(({ key, label, off }) => {
          const value = limits[key] ?? DEFAULT_BACKGROUND_LIMITS[key];
          const patch = (next: Partial<typeof value>) => onChange({ ...DEFAULT_BACKGROUND_LIMITS, ...limits, [key]: { ...value, ...next } });
          return (
            <div key={key} className="flex items-center justify-between gap-3">
              <label className="flex min-w-0 cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={value.enabled}
                  onChange={(e) => patch({ enabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[#1683FF]"
                />
                <span>
                  <span className="block text-[var(--text-primary)]">{label}</span>
                  <span className="block text-[10.5px] text-[var(--text-muted)]">{off}</span>
                </span>
              </label>
              <select
                aria-label={`${label}每天最多几次`}
                disabled={!value.enabled}
                value={value.dailyMax}
                onChange={(e) => patch({ dailyMax: Number(e.target.value) })}
                className="shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 py-1.5 text-xs text-[var(--text-primary)] focus-ring disabled:opacity-50"
              >
                {[...new Set([...DAILY_MAX_CHOICES, value.dailyMax])].map((n) => (
                  <option key={n} value={n}>
                    {n ? `每天 ${n} 次` : "不限次数"}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
        <p className="text-[10.5px] text-[var(--text-muted)]">次数按所有角色合计，没成功的不算。改完要点「保存配置」。正常聊天不受影响。</p>
      </div>
    </div>
  );
}
