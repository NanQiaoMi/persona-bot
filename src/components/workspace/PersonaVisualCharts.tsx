"use client";

import { useId, useState } from "react";
import type { PersonaTraitsSpec } from "@/lib/persona/spec";

export type TraitDimKey = keyof Omit<PersonaTraitsSpec, "source">;

interface TraitRadarDim {
  key: TraitDimKey;
  short: string;
  label: string;
  highHint: string;
  midHint: string;
  lowHint: string;
}

const TRAIT_RADAR_DIMS: TraitRadarDim[] = [
  {
    key: "openness",
    short: "脑洞",
    label: "脑洞好奇",
    highHint: "联想跳跃、喜欢新鲜话题与奇思妙想",
    midHint: "保持适度好奇心，也兼顾现实语境",
    lowHint: "偏好熟悉稳妥的话题，不爱天马行空",
  },
  {
    key: "conscientiousness",
    short: "自律",
    label: "自律靠谱",
    highHint: "做事有条理，答应的事会记在心上",
    midHint: "日常有基本节奏，偶尔也会随性一点",
    lowHint: "随性自由派，不太爱被条条框框束缚",
  },
  {
    key: "extraversion",
    short: "外向",
    label: "外向热场",
    highHint: "接话主动热情，擅长把场子聊热",
    midHint: "熟了之后话不少，看氛围切换活跃度",
    lowHint: "偏安静内敛，更喜欢一对一慢热深聊",
  },
  {
    key: "agreeableness",
    short: "包容",
    label: "温和包容",
    highHint: "柔软体贴，很少正面顶撞或让人下不来台",
    midHint: "平时好说话，踩到原则也会亮态度",
    lowHint: "有锋芒有主见，不会一味顺着对方附和",
  },
  {
    key: "neuroticism",
    short: "敏感",
    label: "情绪敏感",
    highHint: "对语气细节极敏感，容易捕捉弦外之音",
    midHint: "情绪有正常起伏，对态度变化有所察觉",
    lowHint: "神经大条抗压，不大容易因小事内耗",
  },
  {
    key: "emotionalStability",
    short: "稳度",
    label: "情绪稳度",
    highHint: "心态沉稳笃定，突发状况也能接住情绪",
    midHint: "多数时候情绪平稳，熟人面前偶露真性情",
    lowHint: "情绪来得直接鲜明，喜怒更容易挂在脸上",
  },
  {
    key: "recoveryRate",
    short: "好哄",
    label: "好哄程度",
    highHint: "气来得快消得也快，递个台阶就肯顺毛",
    midHint: "小别扭能很快翻篇，大事需要认真安抚",
    lowHint: "闹脾气后余韵较长，需要真诚回应才松口",
  },
];

function describeTraitLevel(dim: TraitRadarDim, pct: number): string {
  if (pct >= 65) return dim.highHint;
  if (pct >= 40) return dim.midHint;
  return dim.lowHint;
}

interface TraitRadarChartProps {
  traits: PersonaTraitsSpec;
  baselineTraits?: PersonaTraitsSpec;
}

export function TraitRadarChart({
  traits,
  baselineTraits,
}: TraitRadarChartProps) {
  const rawId = useId();
  const gradId = `radar-fill-${rawId.replace(/:/g, "")}`;
  const [hoveredKey, setHoveredKey] = useState<TraitDimKey | null>(null);
  const [pinnedKey, setPinnedKey] = useState<TraitDimKey | null>(null);

  const activeKey = hoveredKey ?? pinnedKey;

  const cx = 140;
  const cy = 104;
  const maxR = 60;
  const labelR = 73;
  const count = TRAIT_RADAR_DIMS.length;
  const rings = [1 / 3, 2 / 3, 1];

  const hasBaselineDiff = Boolean(
    baselineTraits &&
      TRAIT_RADAR_DIMS.some(
        (d) =>
          Math.abs((traits[d.key] ?? 0.5) - (baselineTraits[d.key] ?? 0.5)) >=
          0.02
      )
  );

  const vertexPoint = (index: number, radius: number) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    return {
      x: cx + cos * radius,
      y: cy + sin * radius,
      cos,
      sin,
    };
  };

  const ringPath = (scale: number) =>
    TRAIT_RADAR_DIMS.map((_, idx) => {
      const pt = vertexPoint(idx, maxR * scale);
      return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
    }).join(" ");

  const dataCoords = TRAIT_RADAR_DIMS.map((dim, idx) => {
    const raw = traits[dim.key] ?? 0.5;
    const clamped = Math.max(0, Math.min(1, raw));
    const pct = Math.round(clamped * 100);
    const baseRaw = baselineTraits?.[dim.key];
    const basePct =
      typeof baseRaw === "number"
        ? Math.round(Math.max(0, Math.min(1, baseRaw)) * 100)
        : null;
    const pt = vertexPoint(idx, maxR * clamped);
    const labelPt = vertexPoint(idx, labelR);
    let anchor: "start" | "middle" | "end" = "middle";
    if (labelPt.cos > 0.25) anchor = "start";
    else if (labelPt.cos < -0.25) anchor = "end";
    const ly =
      idx === 0
        ? labelPt.y - 4
        : labelPt.sin > 0.65
          ? labelPt.y + 4
          : labelPt.y;

    return {
      ...dim,
      idx,
      pct,
      deltaPct: basePct !== null ? pct - basePct : null,
      x: pt.x,
      y: pt.y,
      lx: labelPt.x,
      ly,
      anchor,
    };
  });

  const dataPolygon = dataCoords
    .map((d) => `${d.x.toFixed(1)},${d.y.toFixed(1)}`)
    .join(" ");

  const baselinePolygon =
    hasBaselineDiff && baselineTraits
      ? TRAIT_RADAR_DIMS.map((dim, idx) => {
          const clamped = Math.max(0, Math.min(1, baselineTraits[dim.key] ?? 0.5));
          const pt = vertexPoint(idx, maxR * clamped);
          return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
        }).join(" ")
      : null;

  const activeDim = activeKey
    ? dataCoords.find((d) => d.key === activeKey) ?? null
    : null;
  const topDim = dataCoords.reduce((best, cur) =>
    cur.pct > best.pct ? cur : best
  );

  return (
    <div className="space-y-2">
      <svg
        viewBox="0 0 280 204"
        role="img"
        aria-label="七维性格雷达图"
        className="w-full max-w-[268px] mx-auto block overflow-visible text-[var(--text-secondary)] select-none"
      >
        <defs>
          <radialGradient id={gradId} cx="50%" cy="50%" r="55%">
            <stop offset="0%" stopColor="#18a999" stopOpacity={0.07} />
            <stop offset="100%" stopColor="#18a999" stopOpacity={0.28} />
          </radialGradient>
        </defs>

        {/* 3 层同心正七边形网格 */}
        {rings.map((scale, idx) => (
          <polygon
            key={scale}
            points={ringPath(scale)}
            fill="none"
            stroke="currentColor"
            strokeOpacity={idx === rings.length - 1 ? 0.18 : 0.1}
            strokeWidth={1}
          />
        ))}

        {/* 7 条放射轴线 */}
        {dataCoords.map((d) => {
          const end = vertexPoint(d.idx, maxR);
          const isActive = activeKey === d.key;
          return (
            <line
              key={d.key}
              x1={cx}
              y1={cy}
              x2={end.x.toFixed(1)}
              y2={end.y.toFixed(1)}
              stroke={isActive ? "#18a999" : "currentColor"}
              strokeOpacity={isActive ? 0.58 : 0.11}
              strokeWidth={isActive ? 1.4 : 1}
            />
          );
        })}

        {/* 初始基线虚线轮廓 */}
        {baselinePolygon && (
          <polygon
            points={baselinePolygon}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.38}
            strokeWidth={1.1}
            strokeDasharray="3 3"
            strokeLinejoin="round"
          />
        )}

        {/* 人格轮廓多边形 */}
        <polygon
          points={dataPolygon}
          fill={`url(#${gradId})`}
          stroke="#18a999"
          strokeWidth={1.5}
          strokeLinejoin="round"
        />

        {/* 7 个可交互顶点与标签 */}
        {dataCoords.map((d) => {
          const isActive = activeKey === d.key;
          return (
            <g
              key={d.key}
              role="button"
              tabIndex={0}
              aria-label={`${d.label} ${d.pct}%`}
              aria-pressed={pinnedKey === d.key}
              onMouseEnter={() => setHoveredKey(d.key)}
              onMouseLeave={() =>
                setHoveredKey((prev) => (prev === d.key ? null : prev))
              }
              onClick={() =>
                setPinnedKey((prev) => (prev === d.key ? null : d.key))
              }
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setPinnedKey((prev) => (prev === d.key ? null : d.key));
                }
              }}
              className="cursor-pointer focus:outline-none"
            >
              {/* 扩大顶点触控/悬停热区 */}
              <circle cx={d.x.toFixed(1)} cy={d.y.toFixed(1)} r={12} fill="transparent" />
              {isActive && (
                <circle
                  cx={d.x.toFixed(1)}
                  cy={d.y.toFixed(1)}
                  r={7}
                  fill="#18a999"
                  fillOpacity={0.22}
                />
              )}
              <circle
                cx={d.x.toFixed(1)}
                cy={d.y.toFixed(1)}
                r={isActive ? 3.6 : 2.8}
                fill="#18a999"
                stroke="var(--surface-card, #ffffff)"
                strokeWidth={1.25}
              />
              <text
                x={d.lx.toFixed(1)}
                y={d.ly.toFixed(1)}
                textAnchor={d.anchor}
                dominantBaseline="central"
                fontSize="10"
              >
                <tspan
                  fill={isActive ? "#18a999" : "var(--text-secondary)"}
                  fontWeight={isActive ? "600" : "500"}
                >
                  {d.short}
                </tspan>
                <tspan
                  dx="3"
                  fill={isActive ? "#18a999" : "var(--text-primary)"}
                  fontWeight="600"
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {d.pct}%
                </tspan>
              </text>
            </g>
          );
        })}
      </svg>

      {baselinePolygon && (
        <div className="flex items-center justify-center gap-3 text-[9.5px] text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-0.5 rounded-full bg-[#18a999]" />
            <span>当前画像</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 border-t border-dashed border-current opacity-60" />
            <span>初始基线</span>
          </span>
        </div>
      )}

      {/* 维度解读条 */}
      <div className="px-2.5 py-1.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))] text-[10.5px] leading-relaxed min-w-0">
        {activeDim ? (
          <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className="font-semibold text-[var(--text-primary)]">
              {activeDim.label}
            </span>
            <span className="tabular-nums font-semibold text-[#18a999]">
              {activeDim.pct}%
            </span>
            {activeDim.deltaPct !== null && activeDim.deltaPct !== 0 && (
              <span
                className={`tabular-nums text-[9.5px] font-medium ${
                  activeDim.deltaPct > 0
                    ? "text-[#18a999]"
                    : "text-amber-600 dark:text-amber-300"
                }`}
              >
                ({activeDim.deltaPct > 0 ? `+${activeDim.deltaPct}` : activeDim.deltaPct}% 较基线)
              </span>
            )}
            <span className="text-[var(--text-secondary)]">
              · {describeTraitLevel(activeDim, activeDim.pct)}
            </span>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 text-[var(--text-muted)]">
            <span className="truncate">
              主特质：<span className="text-[var(--text-primary)] font-medium">{topDim.label}</span>{" "}
              <span className="tabular-nums text-[#18a999] font-semibold">{topDim.pct}%</span>
            </span>
            <span className="shrink-0 text-[9.5px] opacity-85">
              轻点或悬停顶点查看解读
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

interface PadEmotionQuadrantProps {
  pleasure: number;
  arousal: number;
  dominance: number;
  recentPad?: Array<{ p: number; a: number; d: number }>;
  moodLabel?: string;
}

export function PadEmotionQuadrant({
  pleasure,
  arousal,
  dominance,
  recentPad,
  moodLabel,
}: PadEmotionQuadrantProps) {
  const rawId = useId();
  const haloGradId = `pad-halo-${rawId.replace(/:/g, "")}`;

  const clampP = (v: number) => Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
  const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.5));

  const pVal = clampP(pleasure);
  const aVal = clamp01(arousal);
  const dVal = clamp01(dominance);

  const pleasurePct = Math.round(((pVal + 1) / 2) * 100);
  const arousalPct = Math.round(aVal * 100);
  const dominancePct = Math.round(dVal * 100);

  const padX = 16;
  const padY = 12;
  const plotW = 216;
  const plotH = 114;
  const midX = padX + plotW / 2;
  const midY = padY + plotH / 2;

  const mapX = (p: number) => padX + ((clampP(p) + 1) / 2) * plotW;
  const mapY = (a: number) => padY + (1 - clamp01(a)) * plotH;

  const curX = mapX(pVal);
  const curY = mapY(aVal);
  const haloR = 8 + dVal * 9;

  const rawTrail = (recentPad || []).slice(-5);
  const trailPoints = rawTrail.map((pt) => ({
    x: mapX(pt.p),
    y: mapY(pt.a),
    p: pt.p,
    a: pt.a,
  }));
  const lastTrail = trailPoints[trailPoints.length - 1];
  const needsCurrentTail =
    !lastTrail ||
    Math.hypot(lastTrail.x - curX, lastTrail.y - curY) > 1.5;
  const fullTrail =
    trailPoints.length > 0
      ? needsCurrentTail
        ? [...trailPoints, { x: curX, y: curY, p: pVal, a: aVal }]
        : trailPoints
      : [];

  return (
    <div className="space-y-2.5">
      <div className="relative">
        <svg
          viewBox="0 0 248 138"
          role="img"
          aria-label={`PAD 三维情绪象限图${moodLabel ? `，当前心情 ${moodLabel}` : ""}`}
          className="w-full max-w-[248px] mx-auto block text-[var(--text-secondary)] select-none"
        >
          <defs>
            <radialGradient id={haloGradId} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#18a999" stopOpacity={0.36} />
              <stop offset="65%" stopColor="#18a999" stopOpacity={0.14} />
              <stop offset="100%" stopColor="#18a999" stopOpacity={0} />
            </radialGradient>
          </defs>

          {/* 象限底板 */}
          <rect
            x={padX}
            y={padY}
            width={plotW}
            height={plotH}
            rx={10}
            fill="currentColor"
            fillOpacity={0.025}
            stroke="currentColor"
            strokeOpacity={0.12}
            strokeWidth={1}
          />

          {/* 中心十字虚线 */}
          <line
            x1={midX}
            y1={padY + 4}
            x2={midX}
            y2={padY + plotH - 4}
            stroke="currentColor"
            strokeOpacity={0.16}
            strokeWidth={1}
            strokeDasharray="3 3"
          />
          <line
            x1={padX + 4}
            y1={midY}
            x2={padX + plotW - 4}
            y2={midY}
            stroke="currentColor"
            strokeOpacity={0.16}
            strokeWidth={1}
            strokeDasharray="3 3"
          />

          {/* 四角情绪标注 */}
          <text x={padX + 7} y={padY + 12} textAnchor="start" fontSize="9.5" fill="var(--text-muted)">
            焦躁
          </text>
          <text x={padX + plotW - 7} y={padY + 12} textAnchor="end" fontSize="9.5" fill="var(--text-muted)">
            雀跃
          </text>
          <text x={padX + 7} y={padY + plotH - 6} textAnchor="start" fontSize="9.5" fill="var(--text-muted)">
            低落
          </text>
          <text x={padX + plotW - 7} y={padY + plotH - 6} textAnchor="end" fontSize="9.5" fill="var(--text-muted)">
            松弛
          </text>

          {/* 历史情绪渐隐轨迹线与小点 */}
          {fullTrail.length > 1 &&
            fullTrail.slice(0, -1).map((pt, idx) => {
              const next = fullTrail[idx + 1];
              const ratio = (idx + 1) / fullTrail.length;
              return (
                <line
                  key={`seg-${idx}`}
                  x1={pt.x.toFixed(1)}
                  y1={pt.y.toFixed(1)}
                  x2={next.x.toFixed(1)}
                  y2={next.y.toFixed(1)}
                  stroke="#18a999"
                  strokeOpacity={0.16 + ratio * 0.42}
                  strokeWidth={1.3}
                  strokeLinecap="round"
                />
              );
            })}

          {trailPoints.slice(0, needsCurrentTail ? trailPoints.length : -1).map((pt, idx, arr) => {
            const ratio = (idx + 1) / (arr.length + 1);
            return (
              <circle
                key={`hist-${idx}`}
                cx={pt.x.toFixed(1)}
                cy={pt.y.toFixed(1)}
                r={2}
                fill="#18a999"
                fillOpacity={0.22 + ratio * 0.35}
              />
            );
          })}

          {/* 当前情绪点：掌控感光晕 + 中心实心圆 */}
          <circle
            cx={curX.toFixed(1)}
            cy={curY.toFixed(1)}
            r={haloR.toFixed(1)}
            fill={`url(#${haloGradId})`}
          />
          <circle
            cx={curX.toFixed(1)}
            cy={curY.toFixed(1)}
            r={haloR.toFixed(1)}
            fill="none"
            stroke="#18a999"
            strokeOpacity={0.25}
            strokeWidth={0.8}
          />
          <circle
            cx={curX.toFixed(1)}
            cy={curY.toFixed(1)}
            r={4}
            fill="#18a999"
            stroke="var(--surface-card, #ffffff)"
            strokeWidth={1.5}
          >
            <title>{`愉悦 ${pleasurePct}% · 激活 ${arousalPct}% · 掌控 ${dominancePct}%`}</title>
          </circle>
        </svg>

        <div className="flex items-center justify-between text-[9.5px] text-[var(--text-muted)] px-0.5">
          <span>{trailPoints.length > 1 ? "含近期情绪波动轨迹" : "情绪二维象限坐标"}</span>
          <span className="tabular-nums">掌控感光晕 {dominancePct}%</span>
        </div>
      </div>

      {/* 超紧凑 P / A / D 三栏微条 */}
      <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--border-hairline,var(--border-subtle))]">
        <div className="space-y-1 min-w-0">
          <div className="flex items-baseline justify-between text-[10px]">
            <span className="text-[var(--text-muted)] truncate">愉悦 P</span>
            <span className="tabular-nums font-semibold text-[var(--text-primary)]">
              {pleasurePct}%
            </span>
          </div>
          <div className="h-1 rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--accent-teal,#18a999)] transition-all duration-300"
              style={{ width: `${pleasurePct}%` }}
            />
          </div>
        </div>
        <div className="space-y-1 min-w-0">
          <div className="flex items-baseline justify-between text-[10px]">
            <span className="text-[var(--text-muted)] truncate">激活 A</span>
            <span className="tabular-nums font-semibold text-[var(--text-primary)]">
              {arousalPct}%
            </span>
          </div>
          <div className="h-1 rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full bg-sky-500/85 transition-all duration-300"
              style={{ width: `${arousalPct}%` }}
            />
          </div>
        </div>
        <div className="space-y-1 min-w-0">
          <div className="flex items-baseline justify-between text-[10px]">
            <span className="text-[var(--text-muted)] truncate">掌控 D</span>
            <span className="tabular-nums font-semibold text-[var(--text-primary)]">
              {dominancePct}%
            </span>
          </div>
          <div className="h-1 rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full bg-violet-500/85 transition-all duration-300"
              style={{ width: `${dominancePct}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

const INTIMACY_MILESTONES = [
  { min: 0, short: "初识", full: "初识边界" },
  { min: 35, short: "熟人", full: "熟人互损" },
  { min: 65, short: "密友", full: "密友偏爱" },
  { min: 85, short: "挚交", full: "挚交默契" },
] as const;

interface IntimacyStageTrackProps {
  intimacy: number;
  stageLabel: string;
}

export function IntimacyStageTrack({
  intimacy,
  stageLabel,
}: IntimacyStageTrackProps) {
  const pct = Math.max(
    0,
    Math.min(100, Math.round(Number.isFinite(intimacy) ? intimacy : 0))
  );
  const nextStage = INTIMACY_MILESTONES.find((m) => m.min > pct);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[11.5px] text-[var(--text-secondary)] truncate">
            亲密度 / 好感度
          </span>
          <span className="shrink-0 px-2 py-0.5 rounded-full bg-rose-500/10 border border-rose-500/15 text-rose-500 text-[10px] font-medium">
            {stageLabel}
          </span>
        </div>
        <span className="text-rose-500 text-[11.5px] font-semibold tabular-nums shrink-0">
          ♥ {pct}%
        </span>
      </div>

      {/* 进度条 + 比例节点刻度 */}
      <div className="relative pt-0.5 pb-1">
        <div className="h-1.5 rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-rose-400 via-amber-400 to-[#18a999] transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div aria-hidden="true" className="relative h-2 mt-1">
          {INTIMACY_MILESTONES.map((m) => {
            const reached = pct >= m.min;
            return (
              <span
                key={m.min}
                style={{ left: `${m.min}%` }}
                className={`absolute top-1/2 -translate-y-1/2 ${
                  m.min === 0 ? "translate-x-0" : "-translate-x-1/2"
                } w-1.5 h-1.5 rounded-full transition-colors ${
                  reached
                    ? "bg-[#18a999] ring-2 ring-[#18a999]/20"
                    : "bg-black/15 dark:bg-white/20"
                }`}
              />
            );
          })}
        </div>
      </div>

      {/* 四阶刻度胶囊条 */}
      <div className="grid grid-cols-4 gap-1">
        {INTIMACY_MILESTONES.map((m) => {
          const reached = pct >= m.min;
          return (
            <div
              key={m.min}
              className={`px-1 py-0.5 rounded-lg text-center text-[9.5px] tabular-nums truncate border transition-colors ${
                reached
                  ? "bg-[var(--surface-panel,var(--bg-secondary))] border-[var(--border-hairline,var(--border-subtle))] text-[var(--text-primary)] font-medium"
                  : "border-transparent text-[var(--text-muted)] opacity-70"
              }`}
            >
              {m.min} {m.short}
            </div>
          );
        })}
      </div>

      <div className="text-[10px] text-[var(--text-muted)] tabular-nums text-right">
        {nextStage
          ? `距「${nextStage.full}」还差 ${nextStage.min - pct}%`
          : "已达最高阶段「挚交默契」"}
      </div>
    </div>
  );
}
