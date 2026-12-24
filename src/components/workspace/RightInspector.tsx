"use client";
import { thumbUrl } from "@/lib/media/thumb-url";

import { memo, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ImportChatWizard from "@/components/persona/import/ImportChatWizard";
import LineIcon, { type LineIconName } from "@/components/workspace/LineIcon";
import { resolveRelationStage } from "@/lib/emotion/relation-stage";
import { PERSONA_MODES } from "@/lib/grok/persona-modes";
import type { CorpusSummaryPayload } from "@/lib/persona/corpus";
import {
  PersonaMode,
  PersonaRecord,
  PersonaSnapshotMeta,
  SceneAsset,
  SceneAssetCategory,
} from "@/lib/storage/types";
import BlobMascot, { getMascotConfigForPersona } from "./BlobMascot";
import DatesPanel from "./DatesPanel";
import GrowthLogPanel from "./GrowthLogPanel";
import MomentsFeed from "./MomentsFeed";
import PersonaTuningPanel from "./PersonaTuningPanel";
import { IntimacyStageTrack, PadEmotionQuadrant } from "./PersonaVisualCharts";
import WorldAssetsPanel from "./WorldAssetsPanel";

type LibraryTab = "emotion" | "persona" | "memories" | "dates" | "growth" | "corrections";

const LIBRARY_TABS: Array<{ id: LibraryTab; label: string; short: string; icon: LineIconName }> = [
  { id: "emotion", label: "情绪雷达", short: "情绪", icon: "pulse" },
  { id: "persona", label: "五层人格", short: "人格", icon: "layers" },
  { id: "memories", label: "共同记忆", short: "记忆", icon: "book" },
  { id: "dates", label: "日子与提醒", short: "日子", icon: "calendar" },
  { id: "growth", label: "成长日志", short: "成长", icon: "trend" },
  { id: "corrections", label: "纠偏 OOC", short: "纠偏", icon: "shield" },
];

interface RightInspectorProps {
  persona: PersonaRecord | null;
  isStreaming?: boolean;
  autoNudgeEnabled?: boolean;
  onToggleAutoNudge?: () => void;
  thinkMode?: boolean;
  onToggleThink?: () => void;
  deepSearch?: boolean;
  onToggleDeepSearch?: () => void;
  activeMode?: PersonaMode;
  onChangeMode?: (mode: PersonaMode) => void;
  onSavePersonaPatch: (patch: Partial<PersonaRecord>) => Promise<void>;
  onAddCorrection: (reason: string, category: string) => Promise<void>;
  onTriggerProactive: (hoursIdle?: number) => Promise<void>;
  onRefreshPersona?: () => Promise<void>;
  isRefiningReference?: boolean;
  refineReferenceNotice?: string | null;
  latestGrowthNotice?: string | null;
  onDismissGrowthNotice?: () => void;
  onReportGrowth?: (notice: string) => void;
  onRefineReferencePortrait?: (sourceImageUrl?: string) => Promise<void>;
  hasUnreadMoments?: boolean;
  momentsRefreshSignal?: number;
  onClearUnreadMoments?: () => void;
  onMomentsFeedLoaded?: (latestPostId?: string) => void;
  onOpenAvatarPicker: () => void;
  onClose: () => void;
}

function RightInspector({
  persona,
  isStreaming = false,
  autoNudgeEnabled = true,
  onToggleAutoNudge,
  thinkMode = true,
  onToggleThink,
  deepSearch = false,
  onToggleDeepSearch,
  activeMode = "authentic",
  onChangeMode,
  onSavePersonaPatch,
  onAddCorrection,
  onTriggerProactive,
  onRefreshPersona,
  isRefiningReference = false,
  refineReferenceNotice = null,
  latestGrowthNotice = null,
  onDismissGrowthNotice,
  onReportGrowth,
  onRefineReferencePortrait,
  hasUnreadMoments = false,
  momentsRefreshSignal = 0,
  onClearUnreadMoments,
  onMomentsFeedLoaded,
  onOpenAvatarPicker,
  onClose,
}: RightInspectorProps) {
  const [section, setSection] = useState<"activity" | "library">("activity");
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("emotion");
  const [editingPersonaMd, setEditingPersonaMd] = useState<string | null>(null);
  const [editingMemoriesMd, setEditingMemoriesMd] = useState<string | null>(
    null
  );
  const [editingBasic, setEditingBasic] = useState<string | null>(null);
  const [editingAppearance, setEditingAppearance] = useState<string | null>(
    null
  );
  const [newCorrection, setNewCorrection] = useState("");
  const [saving, setSaving] = useState(false);
  const [snapshots, setSnapshots] = useState<PersonaSnapshotMeta[]>([]);
  const [snapshotsExpanded, setSnapshotsExpanded] = useState(false);
  const [evolving, setEvolving] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [importingBundle, setImportingBundle] = useState(false);
  const [uploadingRef, setUploadingRef] = useState(false);
  const [autoGeneratingAnchor, setAutoGeneratingAnchor] = useState(false);
  const [previewRefOpen, setPreviewRefOpen] = useState(false);
  const [advancedExpanded, setAdvancedExpanded] = useState(false);
  const [evolutionNotice, setEvolutionNotice] = useState<string | null>(null);
  const [corpusSummary, setCorpusSummary] = useState<CorpusSummaryPayload | null>(null);
  const [corpusLoaded, setCorpusLoaded] = useState(false);
  const [corpusRefreshTick, setCorpusRefreshTick] = useState(0);
  const [appendModalOpen, setAppendModalOpen] = useState(false);
  const [confirmDeleteCorpus, setConfirmDeleteCorpus] = useState(false);
  const [deletingCorpus, setDeletingCorpus] = useState(false);
  const [corpusNotice, setCorpusNotice] = useState<string | null>(null);
  const [sceneAssets, setSceneAssets] = useState<SceneAsset[]>([]);
  const [assetsRefreshTick, setAssetsRefreshTick] = useState(0);
  const [addAssetOpen, setAddAssetOpen] = useState(false);
  const [newAssetName, setNewAssetName] = useState("");
  const [newAssetCategory, setNewAssetCategory] =
    useState<SceneAssetCategory>("room");
  const [newAssetDesc, setNewAssetDesc] = useState("");
  const [creatingAsset, setCreatingAsset] = useState(false);
  const [assetNotice, setAssetNotice] = useState<string | null>(null);
  const [previewAsset, setPreviewAsset] = useState<SceneAsset | null>(null);
  const bundleFileInputRef = useRef<HTMLInputElement>(null);
  const refImageInputRef = useRef<HTMLInputElement>(null);
  const assetFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const slug = persona?.slug;
    if (!slug || section !== "library" || libraryTab !== "emotion") return;

    let cancelled = false;
    fetch(`/api/personas/${encodeURIComponent(slug)}/assets`, {
      cache: "no-store",
    })
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.success && Array.isArray(data.assets)) {
          setSceneAssets(data.assets as SceneAsset[]);
        }
      })
      .catch(() => {
        // Ignore asset fetch error
      });

    const onUpdated = (e: Event) => {
      const detail = (e as CustomEvent<{ slug?: string }>).detail;
      if (!detail?.slug || detail.slug === slug) {
        setAssetsRefreshTick((t) => t + 1);
      }
    };
    window.addEventListener("personabot:assets-updated", onUpdated);

    return () => {
      cancelled = true;
      window.removeEventListener("personabot:assets-updated", onUpdated);
    };
  }, [persona?.slug, section, libraryTab, assetsRefreshTick]);

  useEffect(() => {
    const slug = persona?.slug;
    if (!slug || section !== "library" || libraryTab !== "memories") return;

    let cancelled = false;
    fetch(`/api/personas/${encodeURIComponent(slug)}/evolve`, {
      cache: "no-store",
    })
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.success && Array.isArray(data.snapshots)) {
          setSnapshots(data.snapshots as PersonaSnapshotMeta[]);
        }
      })
      .catch(() => {
        // Ignore snapshot fetch error
      });

    fetch(`/api/personas/${encodeURIComponent(slug)}/corpus`, {
      cache: "no-store",
    })
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.success) {
          setCorpusSummary((data.summary as CorpusSummaryPayload | null) ?? null);
          setConfirmDeleteCorpus(false);
          setCorpusLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setCorpusLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [persona?.slug, section, libraryTab, corpusRefreshTick]);

  useEffect(() => {
    if (!previewRefOpen && !previewAsset) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPreviewRefOpen(false);
        setPreviewAsset(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewRefOpen, previewAsset]);

  if (!persona) {
    return (
      <aside className="w-full sm:w-[312px] min-w-0 overflow-hidden shrink-0 border-l border-[var(--border-hairline,var(--border-subtle))] bg-[var(--surface-panel,var(--bg-secondary))] p-4 flex items-center justify-center text-xs text-[var(--text-muted)]">
        正在加载角色状态舱...
      </aside>
    );
  }

  const mascotCfg = getMascotConfigForPersona(persona.slug, persona.profile);

  return (
    <aside className="w-full sm:w-[312px] min-w-0 overflow-hidden shrink-0 border-l border-[var(--border-hairline,var(--border-subtle))] bg-[var(--surface-panel,var(--bg-secondary))] flex flex-col h-dvh animate-fade-in">
      {/* Top Close & Centered Hero Avatar */}
      <div className="relative px-4 pt-4 pb-3.5 border-b border-[var(--border-hairline,var(--border-subtle))] flex flex-col items-center shrink-0">
        <button
          type="button"
          onClick={onClose}
          aria-label="收起右侧面板"
          className="absolute top-3.5 right-3.5 w-7 h-7 rounded-full bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] grok-floating-pill flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] active:scale-[0.96] transition-interactive focus-ring cursor-pointer"
          title="收起右侧面板"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>

        <button
          type="button"
          onClick={onOpenAvatarPicker}
          className="group flex flex-col items-center cursor-pointer focus-ring rounded-2xl px-2 py-0.5"
          title="点击更换角色形状与颜色"
        >
          <div className="relative rounded-full p-0.5 transition-transform duration-200 group-hover:scale-[1.03]">
            <BlobMascot
              shape={mascotCfg.shape}
              color={mascotCfg.color}
              image={mascotCfg.image}
              size={56}
              trackPointer
              state={isStreaming ? "working" : "idle"}
            />
          </div>
          <h3 className="mt-2 text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] group-hover:opacity-75 transition-opacity max-w-[220px] truncate">
            {persona.name}
          </h3>
        </button>

        {/* Segmented Control: 动态 | 资料库 */}
        <div className="mt-3 inline-flex items-center p-[3px] rounded-full bg-black/[0.045] dark:bg-white/[0.055] border border-[var(--border-hairline,var(--border-subtle))]">
          <button
            type="button"
            onClick={() => {
              setSection("activity");
              onClearUnreadMoments?.();
            }}
            className={`relative px-4 py-1 rounded-full text-[12px] font-medium transition-interactive focus-ring cursor-pointer ${
              section === "activity"
                ? "bg-[var(--surface-active,var(--bg-composer))] text-[var(--text-primary)] grok-active-row"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>动态</span>
            {hasUnreadMoments && section !== "activity" && (
              <span
                aria-label="有新朋友圈动态"
                className="absolute top-1 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent-rose,#f43f5e)] ring-2 ring-[var(--surface-panel,var(--bg-secondary))]"
              />
            )}
          </button>
          <button
            type="button"
            onClick={() => setSection("library")}
            className={`px-4 py-1 rounded-full text-[12px] font-medium transition-interactive focus-ring cursor-pointer ${
              section === "library"
                ? "bg-[var(--surface-active,var(--bg-composer))] text-[var(--text-primary)] grok-active-row"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            资料库
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 pt-3.5 pb-6 space-y-3.5 text-xs">
        {section === "activity" ? (
          <MomentsFeed
            key={persona.slug}
            persona={persona}
            refreshSignal={momentsRefreshSignal}
            onFeedLoaded={onMomentsFeedLoaded}
          />
        ) : (
          <div className="space-y-3.5 animate-fade-in min-w-0">
            {/* Sub-tabs inside 资料库 */}
            {/* 窄栏里 6 个四字标签挤在一行：改成「图标 + 两字短名」，完整名字放在悬停提示里 */}
            <div
              role="tablist"
              aria-label="资料库分类"
              className="grid grid-cols-6 gap-1 p-1 rounded-2xl bg-black/[0.04] dark:bg-white/[0.05] border border-[var(--border-hairline,var(--border-subtle))]"
            >
              {LIBRARY_TABS.map((tab) => {
                const active = libraryTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    title={tab.label}
                    onClick={() => setLibraryTab(tab.id)}
                    className={`flex flex-col items-center justify-center gap-1 py-1.5 rounded-[12px] text-[10.5px] leading-none font-medium tracking-[-0.01em] transition-interactive focus-ring cursor-pointer min-w-0 ${
                      active
                        ? "bg-[var(--surface-active,var(--bg-composer))] text-[var(--text-primary)] grok-active-row"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <LineIcon name={tab.icon} size={14} />
                    <span className="truncate">{tab.short}</span>
                  </button>
                );
              })}
            </div>

            {latestGrowthNotice && (
              <div className="flex items-start justify-between gap-2 px-3 py-2.5 rounded-2xl bg-[#18a999]/[0.09] border border-[#18a999]/25 text-[11px] text-[#18a999]">
                <span className="leading-relaxed min-w-0 break-words">
                  ✨ 刚刚成长：{latestGrowthNotice}
                </span>
                {onDismissGrowthNotice && (
                  <button
                    type="button"
                    onClick={onDismissGrowthNotice}
                    aria-label="关闭成长提示"
                    className="shrink-0 w-5 h-5 rounded-full inline-flex items-center justify-center opacity-75 hover:opacity-100 hover:bg-[#18a999]/15 transition-all cursor-pointer"
                  >
                    <svg
                      width="10"
                      height="10"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
            )}

            {libraryTab === "emotion" && (
              <div className="space-y-3 min-w-0">
                <div className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                      当前心情
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-[#18a999]/10 border border-[#18a999]/20 text-[#18a999] text-[11px] font-semibold truncate max-w-[160px]">
                      {persona.emotionState.moodLabel ||
                        persona.emotionState.primary}
                    </span>
                  </div>
                  <IntimacyStageTrack
                    intimacy={persona.intimacy}
                    stageLabel={resolveRelationStage(persona.intimacy).label}
                  />
                  {persona.emotionState.sulking && (
                    <div className="mt-1 p-2.5 rounded-xl bg-rose-500/[0.07] border border-rose-500/20 flex items-center justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-[11px] font-semibold text-rose-500 flex items-center gap-1.5 flex-wrap">
                          <span>
                            {persona.emotionState.sulking.level >= 3
                              ? "冷处理中"
                              : persona.emotionState.sulking.level === 2
                                ? "有点闹别扭"
                                : "微微介意"}
                          </span>
                          <span className="text-[10px] font-normal tabular-nums text-[var(--text-muted)]">
                            · 约 {persona.emotionState.sulking.remainingTurns} 轮缓和
                          </span>
                        </div>
                        <div className="text-[10.5px] text-[var(--text-secondary)] truncate">
                          {persona.emotionState.sulking.reason}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          if (saving) return;
                          setSaving(true);
                          try {
                            await onSavePersonaPatch({
                              emotionState: {
                                ...persona.emotionState,
                                moodLabel: "平复下来了",
                                pleasure: Math.max(persona.emotionState.pleasure, 0.1),
                                sulking: null as unknown as undefined,
                              },
                            });
                          } finally {
                            setSaving(false);
                          }
                        }}
                        className="shrink-0 px-2.5 py-1 rounded-full bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] hover:border-rose-400/60 text-[10.5px] font-medium text-[var(--text-primary)] transition-interactive focus-ring cursor-pointer disabled:opacity-50"
                      >
                        直接翻篇
                      </button>
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                      PAD 三维情绪状态机
                    </span>
                    <span className="text-[9.5px] font-mono uppercase tracking-[0.06em] text-[var(--text-muted)]">
                      PAD
                    </span>
                  </div>
                  <PadEmotionQuadrant
                    pleasure={persona.emotionState.pleasure}
                    arousal={persona.emotionState.arousal}
                    dominance={persona.emotionState.dominance}
                    recentPad={persona.emotionState.recentPad}
                    moodLabel={
                      persona.emotionState.moodLabel ||
                      persona.emotionState.primary
                    }
                  />
                </div>

                <div className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2">
                  <div className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                    人格指纹
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {persona.profile.mbti && (
                      <span className="px-2.5 py-0.5 rounded-full bg-[#18a999]/10 border border-[#18a999]/20 text-[#18a999] text-[11px] font-medium">
                        {persona.profile.mbti}
                      </span>
                    )}
                    {persona.profile.zodiac && (
                      <span className="px-2.5 py-0.5 rounded-full bg-purple-500/10 border border-purple-500/20 text-purple-600 dark:text-purple-300 text-[11px] font-medium">
                        {persona.profile.zodiac}
                      </span>
                    )}
                    {persona.profile.personalityTags.map((tag) => (
                      <span
                        key={tag}
                        className="px-2.5 py-0.5 rounded-full bg-[var(--surface-panel,var(--bg-secondary))] text-[var(--text-secondary)] border border-[var(--border-hairline,var(--border-subtle))] text-[11px]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>

                <PersonaTuningPanel
                  key={persona.slug}
                  persona={persona}
                  onRefreshPersona={onRefreshPersona}
                  onReportGrowth={onReportGrowth}
                />

                {/* 基础性格：创建时写的一句话，之后可以在这里慢慢改，每次聊天都会带上 */}
                <div className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
                      基础性格
                    </span>
                    {editingBasic === null ? (
                      <button
                        type="button"
                        onClick={() => setEditingBasic(persona.profile.basicPersonality || "")}
                        className="shrink-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[11px] font-medium transition-colors focus-ring rounded cursor-pointer"
                      >
                        {persona.profile.basicPersonality ? "修改" : "设定"}
                      </button>
                    ) : (
                      <div className="flex gap-2 text-[11px] shrink-0">
                        <button
                          type="button"
                          onClick={() => setEditingBasic(null)}
                          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={async () => {
                            setSaving(true);
                            const trimmed = editingBasic.trim();
                            await onSavePersonaPatch({
                              profile: {
                                ...persona.profile,
                                basicPersonality: trimmed || undefined,
                              },
                            });
                            setEditingBasic(null);
                            setSaving(false);
                          }}
                          className="text-[#18a999] font-semibold hover:opacity-80 transition-opacity cursor-pointer"
                        >
                          保存
                        </button>
                      </div>
                    )}
                  </div>
                  {editingBasic !== null ? (
                    <textarea
                      value={editingBasic}
                      onChange={(e) => setEditingBasic(e.target.value)}
                      rows={2}
                      maxLength={120}
                      placeholder="一句话说清 TA 是什么样的人，例如：嘴硬爱撒娇的深夜搭子，吵架从不先低头"
                      className="w-full p-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))] focus:border-[var(--border-strong)] focus-within-ring text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-surface focus:outline-none"
                    />
                  ) : (
                    <p className="text-[11px] text-[var(--text-muted)] leading-relaxed break-words">
                      {persona.profile.basicPersonality ||
                        "还没写基础性格；写一句话，TA 每次聊天都会按这个性格来，更细的可以在「编辑设定」里慢慢补。"}
                    </p>
                  )}
                </div>

                {/* Consistent Photo Appearance Anchor Editor */}
                <div className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
                        固定外貌与画风锚点
                      </span>
                      {persona.profile.appearanceAnchor && (
                        <span
                          className={`shrink-0 px-2 py-0.5 rounded-full text-[9.5px] font-medium border ${
                            persona.profile.appearanceAnchorLocked
                              ? "bg-amber-500/10 border-amber-500/20 text-amber-600 dark:text-amber-300"
                              : "bg-[#18a999]/10 border-[#18a999]/20 text-[#18a999]"
                          }`}
                        >
                          {persona.profile.appearanceAnchorLocked
                            ? "已手动锁定"
                            : "自动同步"}
                        </span>
                      )}
                    </div>
                    {editingAppearance === null ? (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={autoGeneratingAnchor}
                          onClick={async () => {
                            if (autoGeneratingAnchor) return;
                            setAutoGeneratingAnchor(true);
                            try {
                              const res = await fetch(
                                `/api/personas/${encodeURIComponent(persona.slug)}/assets`,
                                {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({ action: "auto_anchor" }),
                                }
                              );
                              const data = await res.json();
                              if (data?.success) {
                                await onRefreshPersona?.();
                                onReportGrowth?.(
                                  data.usedVision
                                    ? "已看图反推更新外貌与画风锚点"
                                    : "已自动生成外貌与画风锚点"
                                );
                              }
                            } catch {
                              // Ignore auto anchor error
                            } finally {
                              setAutoGeneratingAnchor(false);
                            }
                          }}
                          className="text-[#18a999] text-[10.5px] font-medium hover:opacity-80 transition-opacity focus-ring rounded cursor-pointer disabled:opacity-50"
                        >
                          {autoGeneratingAnchor ? "生成中..." : "✨ 自动生成"}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setEditingAppearance(
                              persona.profile.appearanceAnchor || ""
                            )
                          }
                          className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[11px] font-medium transition-colors focus-ring rounded cursor-pointer"
                        >
                          {persona.profile.appearanceAnchor ? "修改" : "设定"}
                        </button>
                      </div>
                    ) : (
                      <div className="flex gap-2 text-[11px] shrink-0">
                        <button
                          type="button"
                          onClick={() => setEditingAppearance(null)}
                          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={async () => {
                            setSaving(true);
                            const trimmed = editingAppearance.trim();
                            await onSavePersonaPatch({
                              profile: {
                                ...persona.profile,
                                appearanceAnchor: trimmed || undefined,
                                appearanceAnchorLocked: Boolean(trimmed),
                              },
                            });
                            setEditingAppearance(null);
                            setSaving(false);
                          }}
                          className="text-[#18a999] font-semibold hover:opacity-80 transition-opacity cursor-pointer"
                        >
                          保存
                        </button>
                      </div>
                    )}
                  </div>

                  {editingAppearance !== null ? (
                    <textarea
                      value={editingAppearance}
                      onChange={(e) => setEditingAppearance(e.target.value)}
                      rows={3}
                      placeholder="例如：20出头黑长直甜酷少女，常穿卫衣或短裙配长靴，拍照时保持一致外貌特征..."
                      className="w-full p-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))] focus:border-[var(--border-strong)] focus-within-ring text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-surface focus:outline-none"
                    />
                  ) : (
                    <p className="text-[11px] text-[var(--text-muted)] leading-relaxed break-words">
                      {persona.profile.appearanceAnchor ||
                        "未设定固定外貌特征；设定后每次自拍/生图都会自动保持同一人物外貌与画风。"}
                    </p>
                  )}

                  {/* Reference Image Identity Lock */}
                  <div className="pt-2.5 border-t border-[var(--border-hairline,var(--border-subtle))] space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-[var(--text-secondary)]">
                        人物一致性参考图
                      </span>
                      {persona.profile.referenceImageUrl && (
                        <button
                          type="button"
                          onClick={async () => {
                            await onSavePersonaPatch({
                              profile: {
                                ...persona.profile,
                                referenceImageUrl: undefined,
                              },
                            });
                          }}
                          className="text-[var(--text-muted)] hover:text-rose-500 transition-colors cursor-pointer"
                        >
                          清除
                        </button>
                      )}
                    </div>

                    {isRefiningReference && (
                      <div className="flex items-center gap-2 px-2.5 py-2 rounded-xl bg-[#18a999]/[0.09] border border-[#18a999]/25 text-[11px] text-[#18a999]">
                        <span className="inline-block w-2 h-2 rounded-full bg-[#18a999] animate-pulse shrink-0" />
                        <span>✨ 正在提炼标准棚拍参考图…</span>
                      </div>
                    )}

                    {persona.profile.referenceImageUrl ? (
                      <div className="flex items-center gap-2.5 p-2 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))]">
                        <button
                          type="button"
                          onClick={() => setPreviewRefOpen(true)}
                          title="点击放大查看参考图"
                          className="relative group shrink-0 rounded-xl overflow-hidden border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] transition-surface cursor-zoom-in"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={thumbUrl(persona.profile.referenceImageUrl)}
                            alt="人物参考图"
                            loading="lazy"
                            decoding="async"
                            className="w-12 h-12 object-cover"
                          />
                        </button>
                        <div className="flex-1 min-w-0">
                          <div className="text-[11px] font-medium text-[#18a999]">
                            ✓ 已锁定参考图底稿
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)] truncate">
                            后续发自拍将参考此图五官（点击缩略图可放大）
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                        尚未锁定参考图；发送首张自拍后会自动提炼标准定妆照，也可手动上传或直接生成：
                      </div>
                    )}

                    {onRefineReferencePortrait && (
                      <button
                        type="button"
                        disabled={isRefiningReference || uploadingRef}
                        onClick={() =>
                          void onRefineReferencePortrait(
                            persona.profile.referenceImageUrl
                          )
                        }
                        className="w-full py-1.5 px-2.5 rounded-xl bg-[#18a999]/10 hover:bg-[#18a999]/16 border border-[#18a999]/25 text-[11px] font-medium text-[#18a999] transition-interactive focus-ring cursor-pointer disabled:opacity-50"
                      >
                        {isRefiningReference
                          ? "✨ 正在提炼标准参考图..."
                          : persona.profile.referenceImageUrl
                            ? "✨ 重生成标准参考图"
                            : "✨ 生成标准参考图"}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={uploadingRef || isRefiningReference}
                      onClick={() => refImageInputRef.current?.click()}
                      className="w-full py-1.5 px-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] transition-interactive focus-ring cursor-pointer disabled:opacity-50"
                    >
                      {uploadingRef
                        ? "正在保存参考图..."
                        : persona.profile.referenceImageUrl
                          ? "📷 更换人物参考图"
                          : "📷 上传人物参考图"}
                    </button>
                    {refineReferenceNotice && (
                      <div className="text-[10.5px] text-[var(--text-muted)] leading-relaxed px-1">
                        {refineReferenceNotice}
                      </div>
                    )}
                    <input
                      ref={refImageInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        setUploadingRef(true);
                        try {
                          const dataUrl = await new Promise<string>(
                            (resolve, reject) => {
                              const reader = new FileReader();
                              reader.onload = () =>
                                resolve(String(reader.result || ""));
                              reader.onerror = () => reject(new Error("Read error"));
                              reader.readAsDataURL(file);
                            }
                          );
                          const res = await fetch("/api/media/reference", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              slug: persona.slug,
                              dataUrl,
                            }),
                          });
                          const data = await res.json();
                          if (data?.success) {
                            await onRefreshPersona?.();
                            if (data.appearanceAnchorUpdated) {
                              onReportGrowth?.(
                                "已上传参考图，并自动同步外貌与画风锚点"
                              );
                            }
                          }
                        } catch {
                          // Ignore upload error
                        } finally {
                          setUploadingRef(false);
                        }
                      }}
                    />
                  </div>
                </div>

                {/* 世界设定：从聊天 / 朋友圈 / 照片里自动归纳的地点、宠物、物品、人物 */}
                <WorldAssetsPanel slug={persona.slug} personaName={persona.name} />

                {/* Scene / Environment Fixed Asset Library */}
                <div className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
                      🏠 固定场景资产库
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAddAssetOpen((v) => !v);
                        setAssetNotice(null);
                      }}
                      className="text-[#18a999] text-[11px] font-medium hover:opacity-80 transition-opacity focus-ring rounded cursor-pointer shrink-0"
                    >
                      {addAssetOpen ? "收起" : "+ 新增场景"}
                    </button>
                  </div>

                  <p className="text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                    固定 TA 的房间、书桌或常去地点，后续拍照与朋友圈提到对应地点会自动保持环境一致。
                  </p>

                  {addAssetOpen && (
                    <div className="p-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))] space-y-2 animate-fade-in">
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={newAssetName}
                          onChange={(e) => setNewAssetName(e.target.value)}
                          placeholder="名称（如：我的卧室）"
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] focus:border-[var(--border-strong)] focus-within-ring text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-surface focus:outline-none"
                        />
                        <div className="relative shrink-0">
                          <select
                            value={newAssetCategory}
                            onChange={(e) =>
                              setNewAssetCategory(
                                e.target.value as SceneAssetCategory
                              )
                            }
                            className="appearance-none pl-2.5 pr-6 py-1.5 rounded-xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] focus:border-[var(--border-strong)] text-[11px] text-[var(--text-primary)] transition-surface focus:outline-none cursor-pointer"
                          >
                            <option value="room">房间</option>
                            <option value="location">地点</option>
                            <option value="environment">环境</option>
                          </select>
                          <svg
                            width="10"
                            height="10"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                          >
                            <path d="M6 9l6 6 6-6" />
                          </svg>
                        </div>
                      </div>
                      <input
                        type="text"
                        value={newAssetDesc}
                        onChange={(e) => setNewAssetDesc(e.target.value)}
                        placeholder="补充描述（可选，如：暖黄台灯、原木书桌和落地窗）"
                        className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] focus:border-[var(--border-strong)] focus-within-ring text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-surface focus:outline-none"
                      />
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          disabled={creatingAsset}
                          onClick={async () => {
                            if (!newAssetName.trim()) {
                              setAssetNotice("请先输入场景名称（如：我的卧室）");
                              return;
                            }
                            setCreatingAsset(true);
                            setAssetNotice(null);
                            try {
                              const res = await fetch(
                                `/api/personas/${encodeURIComponent(persona.slug)}/assets`,
                                {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({
                                    action: "generate",
                                    name: newAssetName.trim(),
                                    category: newAssetCategory,
                                    description: newAssetDesc.trim() || undefined,
                                  }),
                                }
                              );
                              const data = await res.json();
                              if (data?.success && Array.isArray(data.assets)) {
                                setSceneAssets(data.assets);
                                setNewAssetName("");
                                setNewAssetDesc("");
                                setAddAssetOpen(false);
                              } else {
                                setAssetNotice(data?.error || "生成场景图失败");
                              }
                            } catch {
                              setAssetNotice("网络异常，生成场景图失败");
                            } finally {
                              setCreatingAsset(false);
                            }
                          }}
                          className="py-1.5 px-2 rounded-xl bg-[#18a999] hover:bg-[#149688] disabled:opacity-50 text-white text-[11px] font-medium transition-interactive focus-ring cursor-pointer"
                        >
                          {creatingAsset ? "生成中..." : "✨ AI 生成场景图"}
                        </button>
                        <button
                          type="button"
                          disabled={creatingAsset}
                          onClick={() => assetFileInputRef.current?.click()}
                          className="py-1.5 px-2 rounded-xl bg-[var(--surface-card,var(--bg-composer))] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] transition-interactive focus-ring cursor-pointer disabled:opacity-50"
                        >
                          📷 上传场景图
                        </button>
                      </div>
                      <input
                        ref={assetFileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          setCreatingAsset(true);
                          setAssetNotice(null);
                          try {
                            const dataUrl = await new Promise<string>(
                              (resolve, reject) => {
                                const reader = new FileReader();
                                reader.onload = () =>
                                  resolve(String(reader.result || ""));
                                reader.onerror = () =>
                                  reject(new Error("Read error"));
                                reader.readAsDataURL(file);
                              }
                            );
                            const res = await fetch(
                              `/api/personas/${encodeURIComponent(persona.slug)}/assets`,
                              {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  action: "upload",
                                  name:
                                    newAssetName.trim() ||
                                    file.name.replace(/\.[^.]+$/, "") ||
                                    "上传场景",
                                  category: newAssetCategory,
                                  dataUrl,
                                  description: newAssetDesc.trim() || undefined,
                                }),
                              }
                            );
                            const data = await res.json();
                            if (data?.success && Array.isArray(data.assets)) {
                              setSceneAssets(data.assets);
                              setNewAssetName("");
                              setNewAssetDesc("");
                              setAddAssetOpen(false);
                            } else {
                              setAssetNotice(data?.error || "上传失败");
                            }
                          } catch {
                            setAssetNotice("上传场景图失败");
                          } finally {
                            setCreatingAsset(false);
                          }
                        }}
                      />
                    </div>
                  )}

                  {assetNotice && (
                    <div className="px-2.5 py-1.5 rounded-xl bg-rose-500/[0.08] border border-rose-500/20 text-[10.5px] text-rose-500">
                      {assetNotice}
                    </div>
                  )}

                  {sceneAssets.length === 0 ? (
                    <div className="p-3.5 rounded-xl border border-dashed border-[var(--border-hairline,var(--border-subtle))] text-center text-[10.5px] text-[var(--text-muted)] leading-relaxed">
                      暂无固定场景；点上方「+ 新增场景」或点开聊天/朋友圈照片选「🏠 存为场景资产」
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {sceneAssets.map((asset) => (
                        <div
                          key={asset.id}
                          className="flex items-center gap-2.5 p-2 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] transition-surface"
                        >
                          <button
                            type="button"
                            onClick={() => setPreviewAsset(asset)}
                            className="w-11 h-11 rounded-xl overflow-hidden border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] shrink-0 cursor-zoom-in transition-surface"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={thumbUrl(asset.imageUrl)}
                              alt={asset.name}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          </button>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] font-semibold text-[var(--text-primary)] truncate">
                                {asset.name}
                              </span>
                              <span className="px-1.5 py-0.5 rounded-full bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] text-[9.5px] text-[var(--text-muted)] shrink-0">
                                {asset.category === "room"
                                  ? "房间"
                                  : asset.category === "location"
                                    ? "地点"
                                    : "环境"}
                              </span>
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)] truncate mt-0.5">
                              {asset.description}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const res = await fetch(
                                  `/api/personas/${encodeURIComponent(persona.slug)}/assets?assetId=${encodeURIComponent(asset.id)}`,
                                  { method: "DELETE" }
                                );
                                const data = await res.json();
                                if (data?.success && Array.isArray(data.assets)) {
                                  setSceneAssets(data.assets);
                                }
                              } catch {
                                // Ignore delete error
                              }
                            }}
                            title="删除场景资产"
                            aria-label={`删除场景资产 ${asset.name}`}
                            className="w-6 h-6 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0"
                          >
                            <svg
                              width="10"
                              height="10"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M18 6L6 18M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {libraryTab === "persona" && (
              <div className="space-y-3 min-w-0">
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
                    五层性格结构 (persona.md)
                  </span>
                  {editingPersonaMd === null ? (
                    <button
                      type="button"
                      onClick={() => setEditingPersonaMd(persona.personaMd)}
                      className="shrink-0 text-[#18a999] text-[11px] font-medium hover:opacity-80 transition-opacity focus-ring rounded cursor-pointer"
                    >
                      编辑设定
                    </button>
                  ) : (
                    <div className="flex gap-2 text-[11px] shrink-0">
                      <button
                        type="button"
                        onClick={() => setEditingPersonaMd(null)}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          setSaving(true);
                          await onSavePersonaPatch({
                            personaMd: editingPersonaMd,
                          });
                          setEditingPersonaMd(null);
                          setSaving(false);
                        }}
                        className="text-[#18a999] font-semibold hover:opacity-80 transition-opacity cursor-pointer"
                      >
                        保存
                      </button>
                    </div>
                  )}
                </div>

                {editingPersonaMd !== null ? (
                  <textarea
                    value={editingPersonaMd}
                    onChange={(e) => setEditingPersonaMd(e.target.value)}
                    rows={18}
                    className="w-full p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-strong)] text-xs font-mono leading-relaxed text-[var(--text-primary)] focus:outline-none focus-within-ring transition-surface"
                  />
                ) : (
                  <pre className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] whitespace-pre-wrap break-words text-[11.5px] text-[var(--text-secondary)] leading-relaxed font-sans">
                    {persona.personaMd}
                  </pre>
                )}
              </div>
            )}

            {libraryTab === "memories" && (
              <div className="space-y-3 min-w-0">
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
                    共同记忆库 (memories.md)
                  </span>
                  {editingMemoriesMd === null ? (
                    <button
                      type="button"
                      onClick={() => setEditingMemoriesMd(persona.memoriesMd)}
                      className="shrink-0 text-[#18a999] text-[11px] font-medium hover:opacity-80 transition-opacity focus-ring rounded cursor-pointer"
                    >
                      编辑记忆
                    </button>
                  ) : (
                    <div className="flex gap-2 text-[11px] shrink-0">
                      <button
                        type="button"
                        onClick={() => setEditingMemoriesMd(null)}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          setSaving(true);
                          await onSavePersonaPatch({
                            memoriesMd: editingMemoriesMd,
                          });
                          setEditingMemoriesMd(null);
                          setSaving(false);
                        }}
                        className="text-[#18a999] font-semibold hover:opacity-80 transition-opacity cursor-pointer"
                      >
                        保存
                      </button>
                    </div>
                  )}
                </div>

                {editingMemoriesMd !== null ? (
                  <textarea
                    value={editingMemoriesMd}
                    onChange={(e) => setEditingMemoriesMd(e.target.value)}
                    rows={16}
                    className="w-full p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-strong)] text-xs font-mono leading-relaxed text-[var(--text-primary)] focus:outline-none focus-within-ring transition-surface"
                  />
                ) : (
                  <pre className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] whitespace-pre-wrap break-words text-[11.5px] text-[var(--text-secondary)] leading-relaxed font-sans">
                    {persona.memoriesMd}
                  </pre>
                )}

                {/* Local Corpus Append & Management */}
                <div className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
                      📥 本地聊天语料
                    </span>
                    {corpusSummary && (
                      <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                        {corpusSummary.targetText} / {corpusSummary.total} 条
                      </span>
                    )}
                  </div>

                  {corpusSummary ? (
                    <div className="text-[11px] text-[var(--text-secondary)] space-y-0.5 leading-relaxed">
                      <div>
                        共 {corpusSummary.total} 条消息，{corpusSummary.targetName} 发言{" "}
                        {corpusSummary.targetText} 条
                      </div>
                      <div className="text-[10.5px] text-[var(--text-muted)]">
                        时间跨度：
                        {corpusSummary.dateRange.start && corpusSummary.dateRange.end
                          ? `${corpusSummary.dateRange.start.slice(0, 10)} ~ ${corpusSummary.dateRange.end.slice(0, 10)}`
                          : "无日期"}
                        {" · "}最近导入：
                        {new Date(corpusSummary.importedAt).toLocaleString("zh-CN", {
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {corpusLoaded
                        ? "尚未导入本地聊天语料（记录仅保存在本机，可随时删除）"
                        : "正在读取语料概况..."}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setCorpusNotice(null);
                        setAppendModalOpen(true);
                      }}
                      className="flex-1 min-w-[120px] py-1.5 px-3 rounded-xl bg-[#18a999] hover:bg-[#149688] text-white font-semibold text-[11px] transition-interactive focus-ring cursor-pointer"
                    >
                      补充聊天记录
                    </button>

                    {corpusSummary && !confirmDeleteCorpus && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCorpus(true)}
                        className="py-1.5 px-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] hover:bg-rose-500/10 border border-[var(--border-hairline,var(--border-subtle))] hover:border-rose-500/35 text-[11px] text-[var(--text-secondary)] hover:text-rose-500 transition-interactive cursor-pointer"
                      >
                        删除本地原始语料
                      </button>
                    )}

                    {corpusSummary && confirmDeleteCorpus && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={deletingCorpus}
                          onClick={async () => {
                            setDeletingCorpus(true);
                            setCorpusNotice(null);
                            try {
                              const res = await fetch(
                                `/api/personas/${encodeURIComponent(persona.slug)}/corpus`,
                                { method: "DELETE" }
                              );
                              const data = await res.json();
                              if (data?.success) {
                                setCorpusSummary(null);
                                setConfirmDeleteCorpus(false);
                                setCorpusNotice(
                                  "已删除本地原始语料，不影响已蒸馏的人设与记忆"
                                );
                              } else {
                                setCorpusNotice(data?.error || "删除语料失败");
                              }
                            } catch {
                              setCorpusNotice("删除请求失败");
                            } finally {
                              setDeletingCorpus(false);
                            }
                          }}
                          className="py-1.5 px-2.5 rounded-xl bg-rose-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                        >
                          {deletingCorpus ? "删除中..." : "确认删除"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteCorpus(false)}
                          className="py-1.5 px-2 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] text-[11px] text-[var(--text-secondary)] cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </div>

                  {corpusNotice && (
                    <div className="px-2.5 py-1.5 rounded-xl bg-[#18a999]/[0.09] border border-[#18a999]/25 text-[11px] text-[#18a999] leading-relaxed">
                      {corpusNotice}
                    </div>
                  )}
                </div>

                {/* Evolution, Snapshots & Soul Bundle Card */}
                <div className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
                      ✨ 记忆自进化与灵魂备份
                    </span>
                    <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                      每 4 轮自省学习
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={evolving}
                    onClick={async () => {
                      setEvolving(true);
                      setEvolutionNotice(null);
                      try {
                        const res = await fetch(
                          `/api/personas/${encodeURIComponent(persona.slug)}/evolve`,
                          { method: "POST" }
                        );
                        const data = await res.json();
                        if (data?.success) {
                          if (Array.isArray(data.snapshots)) {
                            setSnapshots(data.snapshots as PersonaSnapshotMeta[]);
                          }
                          setEvolutionNotice(
                            data.summary || "记忆与习惯检查完成"
                          );
                          if (data.evolved) {
                            await onRefreshPersona?.();
                            if (data.summary) {
                              onReportGrowth?.(data.summary);
                            }
                          }
                        } else {
                          setEvolutionNotice(data?.error || "整理失败");
                        }
                      } catch {
                        setEvolutionNotice("网络异常，整理失败");
                      } finally {
                        setEvolving(false);
                      }
                    }}
                    className="w-full py-2 px-3 rounded-full bg-[#18a999] hover:bg-[#149688] disabled:opacity-50 text-white font-semibold text-xs transition-interactive focus-ring cursor-pointer"
                  >
                    {evolving
                      ? "正在归纳记忆与习惯..."
                      : "✨ 立即整理记忆与习惯"}
                  </button>

                  <div className="grid grid-cols-2 gap-1.5">
                    <a
                      href={`/api/personas/${encodeURIComponent(persona.slug)}/bundle`}
                      download={`persona-soul-${persona.slug}.json`}
                      className="py-1.5 px-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] text-center text-[11px] font-medium text-[var(--text-primary)] transition-interactive focus-ring"
                    >
                      📦 导出灵魂包
                    </a>
                    <button
                      type="button"
                      disabled={importingBundle}
                      onClick={() => bundleFileInputRef.current?.click()}
                      className="py-1.5 px-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] transition-interactive focus-ring cursor-pointer disabled:opacity-50"
                    >
                      {importingBundle ? "导入中..." : "📥 导入灵魂包"}
                    </button>
                    <input
                      ref={bundleFileInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        setImportingBundle(true);
                        setEvolutionNotice(null);
                        try {
                          const raw = await file.text();
                          const parsed = JSON.parse(raw);
                          const res = await fetch(
                            `/api/personas/${encodeURIComponent(persona.slug)}/bundle`,
                            {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify(parsed),
                            }
                          );
                          const data = await res.json();
                          if (data?.success) {
                            if (Array.isArray(data.snapshots)) {
                              setSnapshots(
                                data.snapshots as PersonaSnapshotMeta[]
                              );
                            }
                            setEvolutionNotice(
                              "已成功导入灵魂包并自动备份旧版快照"
                            );
                            await onRefreshPersona?.();
                          } else {
                            setEvolutionNotice(data?.error || "导入失败");
                          }
                        } catch {
                          setEvolutionNotice("灵魂包 JSON 解析失败");
                        } finally {
                          setImportingBundle(false);
                        }
                      }}
                    />
                  </div>

                  {evolutionNotice && (
                    <div className="px-2.5 py-1.5 rounded-xl bg-[#18a999]/[0.09] border border-[#18a999]/25 text-[11px] text-[#18a999] leading-relaxed">
                      {evolutionNotice}
                    </div>
                  )}

                  {/* Snapshot History Rollback */}
                  <div className="pt-1.5 border-t border-[var(--border-hairline,var(--border-subtle))]">
                    <button
                      type="button"
                      onClick={() => setSnapshotsExpanded((v) => !v)}
                      className="w-full flex items-center justify-between py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors focus-ring rounded cursor-pointer"
                    >
                      <span className="tabular-nums">历史版本快照 ({snapshots.length})</span>
                      <svg
                        width="11"
                        height="11"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        className={`transition-transform duration-150 ${snapshotsExpanded ? "rotate-180" : ""}`}
                      >
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </button>

                    {snapshotsExpanded && (
                      <div className="mt-1.5 space-y-1.5 max-h-52 overflow-y-auto">
                        {snapshots.length === 0 ? (
                          <div className="p-3 rounded-xl border border-dashed border-[var(--border-hairline,var(--border-subtle))] text-center text-[11px] text-[var(--text-muted)]">
                            暂无历史快照，整理记忆或导入备份后会自动存档
                          </div>
                        ) : (
                          snapshots.map((snap) => (
                            <div
                              key={snap.id}
                              className="p-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))] flex items-start justify-between gap-2"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-[11px] font-medium text-[var(--text-primary)] truncate">
                                  {snap.reason}
                                </div>
                                {snap.summary && (
                                  <div className="text-[10px] text-[var(--text-secondary)] truncate">
                                    {snap.summary}
                                  </div>
                                )}
                                <div className="text-[10px] text-[var(--text-muted)] tabular-nums mt-0.5">
                                  {new Date(snap.createdAt).toLocaleString(
                                    "zh-CN",
                                    {
                                      month: "2-digit",
                                      day: "2-digit",
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    }
                                  )}
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={rollingBackId === snap.id}
                                onClick={async () => {
                                  setRollingBackId(snap.id);
                                  setEvolutionNotice(null);
                                  try {
                                    const res = await fetch(
                                      `/api/personas/${encodeURIComponent(persona.slug)}/snapshots/rollback`,
                                      {
                                        method: "POST",
                                        headers: {
                                          "Content-Type": "application/json",
                                        },
                                        body: JSON.stringify({
                                          snapshotId: snap.id,
                                        }),
                                      }
                                    );
                                    const data = await res.json();
                                    if (data?.success) {
                                      if (Array.isArray(data.snapshots)) {
                                        setSnapshots(
                                          data.snapshots as PersonaSnapshotMeta[]
                                        );
                                      }
                                      setEvolutionNotice(
                                        `已回退至「${snap.reason}」版本`
                                      );
                                      await onRefreshPersona?.();
                                    } else {
                                      setEvolutionNotice(
                                        data?.error || "回退失败"
                                      );
                                    }
                                  } catch {
                                    setEvolutionNotice("回退请求失败");
                                  } finally {
                                    setRollingBackId(null);
                                  }
                                }}
                                className="px-2.5 py-1 rounded-full bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] hover:border-[#18a999] text-[10.5px] font-medium text-[var(--text-primary)] shrink-0 transition-interactive focus-ring cursor-pointer disabled:opacity-50"
                              >
                                {rollingBackId === snap.id
                                  ? "回退中..."
                                  : "一键回退"}
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {libraryTab === "dates" && persona && (
              <DatesPanel key={persona.slug} slug={persona.slug} personaName={persona.name} />
            )}

            {libraryTab === "growth" && persona && (
              <GrowthLogPanel
                slug={persona.slug}
                refreshKey={persona.updatedAt}
                onChanged={onRefreshPersona}
              />
            )}

            {libraryTab === "corrections" && (
              <div className="space-y-3 min-w-0">
                <div className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-2.5">
                  <div className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                    新增行为纠偏 (OOC Guard)
                  </div>
                  <textarea
                    value={newCorrection}
                    onChange={(e) => setNewCorrection(e.target.value)}
                    rows={3}
                    placeholder="例如：她生气时绝不会主动讲道理，只会发个冷笑话或说“随便你”..."
                    className="w-full p-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] border border-[var(--border-hairline,var(--border-subtle))] focus:border-[var(--border-strong)] focus-within-ring text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-surface focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!newCorrection.trim() || saving}
                    onClick={async () => {
                      setSaving(true);
                      await onAddCorrection(newCorrection.trim(), "style");
                      setNewCorrection("");
                      setSaving(false);
                    }}
                    className="w-full py-2 rounded-full bg-[#18a999] hover:bg-[#149688] disabled:opacity-40 text-white font-semibold text-xs transition-interactive focus-ring cursor-pointer"
                  >
                    写入永久纠偏层
                  </button>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums px-0.5">
                    已生效纠偏记录 ({persona.corrections?.length || 0})
                  </div>
                  {!persona.corrections || persona.corrections.length === 0 ? (
                    <div className="p-4 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-dashed border-[var(--border-hairline,var(--border-subtle))] text-center text-[11px] text-[var(--text-muted)] leading-relaxed">
                      暂无纠偏记录，也可以在聊天气泡上右键选「不像 TA」
                    </div>
                  ) : (
                    persona.corrections.map((item) => (
                      <div
                        key={item.id}
                        className="p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-1"
                      >
                        <div className="text-[#18a999] text-[12px] font-medium leading-relaxed break-words">
                          ✓ {item.correction}
                        </div>
                        {item.botResponse && (
                          <div className="text-[10.5px] text-[var(--text-muted)] truncate">
                            针对原回复：{item.botResponse}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* Collapsible Chat Preferences & AI Advanced Controls */}
            <div className="pt-2 border-t border-[var(--border-hairline,var(--border-subtle))]">
              <button
                type="button"
                onClick={() => setAdvancedExpanded((v) => !v)}
                className="w-full px-3.5 py-2.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] hover:border-[var(--border-strong)] flex items-center justify-between text-[11.5px] font-medium text-[var(--text-primary)] transition-surface focus-ring cursor-pointer"
              >
                <span>⚙️ 对话偏好与高级设定</span>
                <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                  <span>{advancedExpanded ? "收起" : "展开"}</span>
                  <svg
                    width="11"
                    height="11"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className={`transition-transform duration-150 ${advancedExpanded ? "rotate-180" : ""}`}
                  >
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </span>
              </button>

              {advancedExpanded && (
                <div className="mt-2 p-3.5 rounded-2xl bg-[var(--surface-card,var(--bg-composer))] border border-[var(--border-hairline,var(--border-subtle))] shadow-[var(--active-row-shadow)] space-y-3 animate-fade-in">
                  <div className="grid grid-cols-2 gap-2">
                    {onToggleThink && (
                      <button
                        type="button"
                        onClick={onToggleThink}
                        className={`px-2.5 py-2 rounded-xl border text-[11px] font-medium flex items-center justify-center gap-1.5 transition-interactive focus-ring cursor-pointer ${
                          thinkMode
                            ? "border-[#18a999]/55 bg-[#18a999]/10 text-[#18a999]"
                            : "border-[var(--border-hairline,var(--border-subtle))] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <span>✦</span>
                        <span>内心心声</span>
                      </button>
                    )}
                    {onToggleDeepSearch && (
                      <button
                        type="button"
                        onClick={onToggleDeepSearch}
                        className={`px-2.5 py-2 rounded-xl border text-[11px] font-medium flex items-center justify-center gap-1.5 transition-interactive focus-ring cursor-pointer ${
                          deepSearch
                            ? "border-sky-500/55 bg-sky-500/10 text-sky-600 dark:text-sky-300"
                            : "border-[var(--border-hairline,var(--border-subtle))] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <span>🌐</span>
                        <span>联网搜素</span>
                      </button>
                    )}
                  </div>

                  {onChangeMode && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] text-[var(--text-muted)]">
                        说话尺度模式
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(Object.keys(PERSONA_MODES) as PersonaMode[]).map((mKey) => {
                          const spec = PERSONA_MODES[mKey];
                          const active = activeMode === mKey;
                          return (
                            <button
                              key={mKey}
                              type="button"
                              onClick={() => onChangeMode(mKey)}
                              className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-medium text-left flex items-center gap-1.5 transition-interactive focus-ring cursor-pointer ${
                                active
                                  ? "bg-[var(--surface-active,var(--bg-composer))] border-[#18a999]/55 text-[var(--text-primary)] grok-active-row"
                                  : "border-[var(--border-hairline,var(--border-subtle))] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                              }`}
                            >
                              <LineIcon name={spec.icon} size={13} />
                              <span className="truncate">{spec.shortLabel}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 这个角色会不会像真人一样主动来找你（有频率上限、避开睡觉时间） */}
                  {!persona.isMaster && persona.slug !== "master-bot" && (
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-hairline,var(--border-subtle))]">
                      <div className="min-w-0">
                        <div className="text-[11.5px] font-medium text-[var(--text-primary)]">
                          允许 TA 主动找我
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          按时间、亲密度和聊过的事自然来找你，每天有上限
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={persona.profile.allowProactive !== false}
                        onClick={() =>
                          void onSavePersonaPatch({
                            profile: {
                              ...persona.profile,
                              allowProactive: persona.profile.allowProactive === false ? undefined : false,
                            },
                          })
                        }
                        className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 focus-ring cursor-pointer ${
                          persona.profile.allowProactive !== false
                            ? "bg-[#18a999]"
                            : "bg-black/15 dark:bg-white/20"
                        }`}
                      >
                        <span
                          className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                            persona.profile.allowProactive !== false ? "translate-x-4" : "translate-x-0"
                          }`}
                        />
                      </button>
                    </div>
                  )}

                  {onToggleAutoNudge && (
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-hairline,var(--border-subtle))]">
                      <div className="min-w-0">
                        <div className="text-[11.5px] font-medium text-[var(--text-primary)]">
                          未回复主动追问
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          沉默 45 秒后结合语境轻敲你
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={autoNudgeEnabled}
                        onClick={onToggleAutoNudge}
                        className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 focus-ring cursor-pointer ${
                          autoNudgeEnabled
                            ? "bg-[#18a999]"
                            : "bg-black/15 dark:bg-white/20"
                        }`}
                      >
                        <span
                          className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                            autoNudgeEnabled ? "translate-x-4" : "translate-x-0"
                          }`}
                        />
                      </button>
                    </div>
                  )}

                  <div className="space-y-1.5 pt-2 border-t border-[var(--border-hairline,var(--border-subtle))]">
                    <div className="text-[11px] text-[var(--text-muted)]">
                      主动破冰模拟
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      <button
                        type="button"
                        onClick={() => void onTriggerProactive(1)}
                        className="py-1.5 px-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] text-left text-[11px] text-[var(--text-primary)] transition-interactive focus-ring cursor-pointer"
                      >
                        ⚡ 结合当前时段主动找你开口
                      </button>
                      <button
                        type="button"
                        onClick={() => void onTriggerProactive(12)}
                        className="py-1.5 px-2.5 rounded-xl bg-[var(--surface-panel,var(--bg-secondary))] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline,var(--border-subtle))] hover:border-[var(--border-strong)] text-left text-[11px] text-[var(--text-primary)] transition-interactive focus-ring cursor-pointer"
                      >
                        🌙 模拟冷落 TA 12 小时后的吐槽
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {previewRefOpen &&
        persona.profile.referenceImageUrl &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[120] flex flex-col items-center justify-center bg-black/75 backdrop-blur-md p-6 animate-fade-in"
            onClick={() => setPreviewRefOpen(false)}
          >
            <div
              className="relative max-w-xl w-full flex flex-col items-center gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={persona.profile.referenceImageUrl}
                alt={`${persona.name} 人物参考图`}
                className="max-h-[75vh] max-w-full rounded-2xl shadow-2xl object-contain bg-white/5"
              />
              <div className="flex items-center gap-2.5 px-4 py-2 rounded-full bg-black/60 text-white text-xs">
                <span>{persona.name} · 人物一致性参考图</span>
                <button
                  type="button"
                  onClick={() => setPreviewRefOpen(false)}
                  className="px-2.5 py-1 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
      {previewAsset &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[120] flex flex-col items-center justify-center bg-black/75 backdrop-blur-md p-6 animate-fade-in"
            onClick={() => setPreviewAsset(null)}
          >
            <div
              className="relative max-w-xl w-full flex flex-col items-center gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewAsset.imageUrl}
                alt={previewAsset.name}
                className="max-h-[75vh] max-w-full rounded-2xl shadow-2xl object-contain bg-white/5"
              />
              <div className="flex items-center gap-2.5 px-4 py-2 rounded-full bg-black/60 text-white text-xs">
                <span className="max-w-xs truncate">
                  {previewAsset.name} · {previewAsset.description}
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewAsset(null)}
                  className="px-2.5 py-1 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {appendModalOpen &&
        persona &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-[120] flex items-end md:items-center justify-center md:p-4 bg-[var(--surface-overlay,rgba(15,15,20,0.45))] backdrop-blur-sm animate-fade-in"
            onClick={() => setAppendModalOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="补充聊天记录"
              className="w-full h-dvh md:h-auto md:max-h-[90dvh] md:max-w-2xl flex flex-col rounded-none md:rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-secondary)] text-[var(--text-primary)] shadow-[var(--popover-shadow,0_20px_50px_rgba(0,0,0,0.22))] overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <ImportChatWizard
                variant="modal"
                mode="append"
                appendContext={{
                  slug: persona.slug,
                  personaName: persona.name,
                  defaultTargetName: corpusSummary?.targetName || persona.name,
                }}
                onClose={() => setAppendModalOpen(false)}
                onSuccess={async () => {
                  setAppendModalOpen(false);
                  setCorpusNotice("已增量补充聊天记录并创建备份快照");
                  setCorpusRefreshTick((t) => t + 1);
                  await onRefreshPersona?.();
                }}
              />
            </div>
          </div>,
          document.body
        )}
    </aside>
  );
}

export default memo(RightInspector);
