"use client";

import { lastTurnCreatedBot, regenerableReplyId } from "@/lib/chat/last-turn";
import { stopReading } from "@/lib/ui/read-aloud";
import { useCallback, useEffect, useState } from "react";
import SplashScreen, { shouldShowSplash } from "./SplashScreen";
import { useStableCallback } from "@/lib/hooks/use-stable-callback";
import type { ConversationMessage, PersonaMode } from "@/lib/storage/types";
import HistoryPanel from "./HistoryPanel";
import MyMomentsPanel from "./MyMomentsPanel";
import { useMyMomentUpdates } from "./hooks/useMyMomentUpdates";
import FavoritesPanel from "./FavoritesPanel";
import RecapPanel from "./RecapPanel";
import { useFavorites } from "./hooks/useFavorites";
import type { FavoriteItem, FavoriteTarget } from "@/lib/chat/favorites";
import LeftSidebar from "./LeftSidebar";
import ChatStage from "./ChatStage";
import StreamNoticeBar from "./StreamNoticeBar";
import { needsSettingsFix } from "@/lib/llm/upstream-error";
import RightInspector from "./RightInspector";
import CreateBotModal from "./CreateBotModal";
import CreateGroupModal from "./CreateGroupModal";
import AvatarPickerModal from "./AvatarPickerModal";
import CommandPalette from "./CommandPalette";
import ImportModal from "@/components/ImportModal";
import type { RestoreRequest } from "@/components/settings/BackupPanel";
import DataDamageNotice from "./DataDamageNotice";
import SettingsModal from "@/components/settings/SettingsModal";
import { useChatChannel } from "./hooks/useChatChannel";
import { useDrafts } from "./hooks/useDrafts";
import { useWorkspaceTheme } from "./hooks/useWorkspaceTheme";
import { useMomentUpdates } from "./hooks/useMomentUpdates";
import { usePersonaData } from "./hooks/usePersonaData";
import { useReferencePortrait } from "./hooks/useReferencePortrait";
import { useGroupList } from "./hooks/useGroupList";
import { useMessageBurst } from "./hooks/useMessageBurst";
import { useChannelReset } from "./hooks/useChannelReset";
import { useOlderMessages } from "./hooks/useOlderMessages";
import { useMediaRecovery } from "./hooks/useMediaRecovery";
import { useInflightWatch } from "./hooks/useInflightWatch";
import { useAmbientChat } from "./hooks/useAmbientChat";
import { useProactiveOutreach } from "./hooks/useProactiveOutreach";
import { usePersonaChannel } from "./hooks/usePersonaChannel";
import { useGroupChannel } from "./hooks/useGroupChannel";
import { useStreamRequest } from "./hooks/useStreamRequest";
import { useSendMessage } from "./hooks/useSendMessage";

interface GrokWorkspaceProps {
  initialSlug?: string;
}

/** 手机宽度（< 768px，对应 Tailwind 的 md 断点以下）：侧栏改为浮层、默认收起 */
function isPhoneViewport(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
}

export default function GrokWorkspace({ initialSlug }: GrokWorkspaceProps) {
  // 启动动画：整个页面只播一次；客户端路由切换回来时直接跳过
  // 只决定要不要挂载；退场与工作台浮现由 SplashScreen 自己驱动，不回传状态，避免整个工作台重渲染
  const [showSplash] = useState(() => shouldShowSplash());
  const [splashSteps, setSplashSteps] = useState({ personas: false, groups: false, detail: false });
  const markSplashStep = useCallback((step: "personas" | "groups" | "detail") => {
    setSplashSteps((prev) => (prev[step] ? prev : { ...prev, [step]: true }));
  }, []);
  const [thinkMode, setThinkMode] = useState(true);
  const [deepSearch, setDeepSearch] = useState(false);
  const [autoNudgeEnabled, setAutoNudgeEnabled] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // 手机（< 768px）打开时侧栏默认收起：服务端渲染默认展开，挂载后再按屏幕宽度收起，避免水合不一致
  useEffect(() => {
    if (isPhoneViewport()) queueMicrotask(() => setSidebarOpen(false));
  }, []);

  // 以下 hook 的先后顺序就是副作用的执行顺序，调整前先确认没有依赖
  const channel = useChatChannel(initialSlug);
  const {
    setActiveSlug,
    streaming,
    setActiveMode,
    activeSlug,
    activeGroupId,
    messages,
    activeMode,
  } = channel;
  const { sidebarDrafts, input, setInput, currentDraftKey, setDraft } = useDrafts(channel);
  const { handleToggleTheme, theme } = useWorkspaceTheme();
  const {
    unreadMomentsBySlug,
    momentsRefreshSignalBySlug,
    handleClearUnreadMoments,
    handleMomentsFeedLoaded,
    checkMomentsUpdate,
    momentCheckTimersRef,
  } = useMomentUpdates(channel);
  const {
    personas,
    displayPersona,
    storePersona,
    handleSavePersonaPatch,
    handleAddCorrection,
    handleTriggerProactive,
    loadActivePersonaDetail,
    loadPersonaList,
    activePersona,
    setGrowthNoticeBySlug,
    handleQuickCorrect,
    handleRelayToMaster,
    growthNoticeBySlug,
    setPersonaBySlug,
  } = usePersonaData(channel, { checkMomentsUpdate });
  const {
    handleRefineReferencePortrait,
    refiningRefSlugs,
    refineRefNotice,
  } = useReferencePortrait(channel, { loadActivePersonaDetail });
  const {
    groups,
    activeGroup,
    loadGroups,
    groupSeenRef,
  } = useGroupList(channel, { loadPersonaList });
  const {
    flushPendingBurst,
    pendingBurst,
    clearScheduledFollowup,
    burstTimerRef,
    pendingBurstDataRef,
    setPendingBurst,
    scheduleBurstFlush,
  } = useMessageBurst(channel);
  useChannelReset(channel, { flushPendingBurst, momentCheckTimersRef });
  const { handleRetryMedia, requestMediaRecover } = useMediaRecovery(channel);
  const { olderState, loadOlder } = useOlderMessages(channel);
  const {
    backgroundTyping,
    checkInflightOnce,
    watchInflight,
  } = useInflightWatch(channel, { requestMediaRecover });
  const {
    groupTyping,
    newMessagesFromId,
    flushAmbientPlayback,
    setNewMessagesFromId,
    setGroupTyping,
    requestAmbient,
    lastUserActivityRef,
  } = useAmbientChat(channel, { loadGroups, input, pendingBurst });
  const {
    personaUnread,
    clearPersonaUnread,
    openPersonaRef,
  } = useProactiveOutreach(channel, {
    autoNudgeEnabled,
    pendingBurst,
    input,
    loadPersonaList,
    loadActivePersonaDetail,
  });
  const {
    handleSelectPersona,
  } = usePersonaChannel(channel, {
    loadPersonaList,
    loadActivePersonaDetail,
    markSplashStep,
    loadGroups,
    checkInflightOnce,
    watchInflight,
    clearPersonaUnread,
    flushPendingBurst,
  });
  // 换了聊天或离开页面：不再接着读
  useEffect(() => stopReading, [activeSlug, activeGroupId]);
  // 点系统通知时进入那个聊天
  useEffect(() => {
    openPersonaRef.current = handleSelectPersona;
  });
  const {
    handleSelectGroup,
    setShowCreateGroup,
    handleDeleteGroup,
    groupLoadingId,
    showCreateGroup,
    handleCreateGroup,
  } = useGroupChannel(channel, {
    flushAmbientPlayback,
    setNewMessagesFromId,
    setGroupTyping,
    requestAmbient,
    flushPendingBurst,
    checkInflightOnce,
    watchInflight,
    loadActivePersonaDetail,
    groupSeenRef,
    loadGroups,
    setDraft,
    handleSelectPersona,
  });
  const {
    handleStopStreaming,
    streamNotice,
    setStreamNotice,
    runStreamRequest,
  } = useStreamRequest(channel, {
    clearScheduledFollowup,
    deepSearch,
    thinkMode,
    setPersonaBySlug,
    activePersona,
    loadActivePersonaDetail,
    loadPersonaList,
    momentCheckTimersRef,
    checkMomentsUpdate,
    handleRefineReferencePortrait,
    requestMediaRecover,
    loadGroups,
  });
  const {
    handleSend,
    handleQuickSend,
    handleClearHistory,
handleRestoreHistory,
    handleRegenerate,
    handleEditResend,
  } = useSendMessage(channel, {
    input,
    setInput,
    flushAmbientPlayback,
    lastUserActivityRef,
    clearScheduledFollowup,
    burstTimerRef,
    pendingBurstDataRef,
    setPendingBurst,
    scheduleBurstFlush,
    runStreamRequest,
    thinkMode,
    deepSearch,
    loadGroups,
    loadPersonaList,
    personas,
  });

  const [showInspector, setShowInspector] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [restoreRequest, setRestoreRequest] = useState<RestoreRequest | null>(null);
  /** 打开着的聊天记录；focus 是从收藏或记忆跳过来要定位的那条 */
  const [showHistory, setShowHistory] = useState<{ focus?: Pick<FavoriteItem, "id" | "target" | "chatTitle"> } | null>(null);
  const [showFavorites, setShowFavorites] = useState(false);
  const [showMyMoments, setShowMyMoments] = useState(false);
  const [showRecap, setShowRecap] = useState(false);
  const myMomentsVersion = useMyMomentUpdates(showMyMoments, () => setShowMyMoments(true));
  const { toggleFavorite } = useFavorites(channel, () => setShowFavorites(true));
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [showCreateBot, setShowCreateBot] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowCommandPalette((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setShowCreateBot(true);
      } else if ((e.metaKey || e.ctrlKey) && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (personas[idx]) {
          e.preventDefault();
          setActiveSlug(personas[idx].slug);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [personas, setActiveSlug]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (streaming && displayPersona) {
      document.title = `${displayPersona.name} 正在输入... · PersonaBot`;
    } else if (displayPersona) {
      document.title = `${displayPersona.name} — PersonaBot`;
    } else {
      document.title = "PersonaBot — Grok Bot 拟人桌面工作台";
    }
  }, [streaming, displayPersona]);

  // 稳定回调：传给 memo 子组件（LeftSidebar / RightInspector），身份永不变，调用时总是最新逻辑
  // 注意：本组件没有提前 return，以下 hooks 都在无条件路径上
  // 手机上侧栏是盖在聊天上的浮层：选完角色 / 群聊就收起，直接进入聊天
  const sidebarSelectPersona = useStableCallback((slug: string) => {
    handleSelectPersona(slug);
    if (isPhoneViewport()) setSidebarOpen(false);
  });
  const sidebarSelectGroup = useStableCallback((groupId: string) => {
    handleSelectGroup(groupId);
    if (isPhoneViewport()) setSidebarOpen(false);
  });
  const sidebarCreateGroup = useStableCallback(() => setShowCreateGroup(true));
  const sidebarDeleteGroup = useStableCallback(handleDeleteGroup);
  const sidebarOpenSettings = useStableCallback(() => setShowSettings(true));
  const sidebarOpenFavorites = useStableCallback(() => setShowFavorites(true));
  const sidebarOpenMyMoments = useStableCallback(() => setShowMyMoments(true));
  const sidebarOpenRecap = useStableCallback(() => setShowRecap(true));
  const sidebarOpenCommandPalette = useStableCallback(() => setShowCommandPalette(true));
  const sidebarOpenCreateBot = useStableCallback(() => setShowCreateBot(true));
  const sidebarToggleTheme = useStableCallback(handleToggleTheme);
  const sidebarCollapse = useStableCallback(() => setSidebarOpen(false));

  const inspectorToggleAutoNudge = useStableCallback(() => setAutoNudgeEnabled((v) => !v));
  const inspectorToggleThink = useStableCallback(() => setThinkMode((v) => !v));
  const inspectorToggleDeepSearch = useStableCallback(() => setDeepSearch((v) => !v));
  const inspectorChangeMode = useStableCallback((m: PersonaMode) => setActiveMode(m));
  const inspectorSavePersonaPatch = useStableCallback(handleSavePersonaPatch);
  const inspectorAddCorrection = useStableCallback((reason: string, category: string) =>
    handleAddCorrection(reason, category)
  );
  const inspectorTriggerProactive = useStableCallback(handleTriggerProactive);
  const inspectorRefreshPersona = useStableCallback(async () => {
    await Promise.all([loadActivePersonaDetail(activeSlug), loadPersonaList()]);
  });
  const inspectorDismissGrowthNotice = useStableCallback(() => {
    if (!activePersona) return;
    setGrowthNoticeBySlug((prev) => ({
      ...prev,
      [activePersona.slug]: null,
    }));
  });
  const inspectorReportGrowth = useStableCallback((notice: string) => {
    if (!activePersona) return;
    setGrowthNoticeBySlug((prev) => ({
      ...prev,
      [activePersona.slug]: notice,
    }));
  });
  const inspectorRefineReferencePortrait = useStableCallback(async (sourceUrl?: string) => {
    if (!activePersona) return;
    await handleRefineReferencePortrait(activePersona.slug, {
      sourceImageUrl: sourceUrl,
      mode: "manual",
    });
  });
  const inspectorOpenAvatarPicker = useStableCallback(() => setShowAvatarPicker(true));
  const inspectorOpenMessage = useStableCallback((id: string) => {
    if (activePersona) setShowHistory({ focus: { id, target: { slug: activePersona.slug }, chatTitle: activePersona.name } });
  });
  const inspectorClose = useStableCallback(() => setShowInspector(false));

  // 从收藏跳过来时用收藏自带的聊天信息：切换还没完成也不会打开成上一个聊天
  const historyFocus = showHistory?.focus;
  const historyTarget: FavoriteTarget =
    historyFocus?.target ?? (activeGroup ? { groupId: activeGroup.id } : { slug: displayPersona?.slug ?? activeSlug });
  const historyChat = {
    key: JSON.stringify(historyTarget),
    target: historyTarget,
    title: historyFocus?.chatTitle ?? (activeGroup ? activeGroup.name : displayPersona?.name ?? ""),
  };

  return (
    <>
    {showSplash && <SplashScreen ready={Boolean(activePersona)} steps={splashSteps} />}
    <div
      className="splash-reveal flex h-dvh w-screen overflow-hidden bg-[var(--surface-canvas,var(--bg-primary))] text-[var(--text-primary)]"
    >
      {sidebarOpen && (
        <>
        {/* 手机上侧栏盖在聊天上面：点空白处收起 */}
        <div
          aria-hidden="true"
          onClick={sidebarCollapse}
          className="md:hidden fixed inset-0 z-40 bg-[var(--surface-overlay,rgba(0,0,0,0.32))] backdrop-blur-[2px] animate-fade-in"
        />
        <div className="fixed inset-y-0 left-0 z-50 flex shadow-[var(--popover-shadow,0_20px_50px_rgba(0,0,0,0.22))] md:static md:z-auto md:shadow-none">
        <LeftSidebar
          personas={personas}
          activeSlug={activeSlug}
          isStreaming={Boolean(streaming)}
          draftsBySlug={sidebarDrafts}
          unreadBySlug={personaUnread}
          onSelectPersona={sidebarSelectPersona}
          groups={groups}
          activeGroupId={activeGroupId}
          onSelectGroup={sidebarSelectGroup}
          onCreateGroup={sidebarCreateGroup}
          onDeleteGroup={sidebarDeleteGroup}
          onOpenSettings={sidebarOpenSettings}
          onOpenFavorites={sidebarOpenFavorites}
          onOpenMyMoments={sidebarOpenMyMoments}
          onOpenRecap={sidebarOpenRecap}
          onOpenCommandPalette={sidebarOpenCommandPalette}
          onOpenCreateBot={sidebarOpenCreateBot}
          theme={theme}
          onToggleTheme={sidebarToggleTheme}
          onCollapse={sidebarCollapse}
        />
        </div>
        </>
      )}

      <div className="relative flex min-w-0 flex-1">
      <ChatStage
        onRetryMedia={handleRetryMedia}
        persona={displayPersona}
        personas={personas}
        messages={channel.displayMessages}
        olderState={olderState}
        onLoadOlder={loadOlder}
        onOpenHistory={() => setShowHistory({})}
        streaming={streaming}
        input={input}
        onChangeInput={setInput}
        onSend={handleSend}
        onStopStreaming={handleStopStreaming}
        onQuickSend={handleQuickSend}
        onTriggerProactive={handleTriggerProactive}
        onClearHistory={handleClearHistory}
        onQuickCorrect={handleQuickCorrect}
        onRegenerate={handleRegenerate}
        sendPending={pendingBurst}
        onEditResend={handleEditResend}
        onToggleFavorite={toggleFavorite}
        onRelayToMaster={activeGroup ? undefined : handleRelayToMaster}
        onSelectPersona={handleSelectPersona}
        activeGroup={activeGroup}
        groupLoading={activeGroupId !== null && groupLoadingId === activeGroupId}
        onOpenGroup={handleSelectGroup}
        onExitGroup={() => handleSelectPersona("master-bot")}
        groupTyping={groupTyping}
        backgroundTypingName={
          backgroundTyping === "对方" ? displayPersona?.name || "对方" : backgroundTyping
        }
        newMessagesFromId={newMessagesFromId}
        thinkMode={thinkMode}
        onToggleThink={() => setThinkMode((v) => !v)}
        deepSearch={deepSearch}
        onToggleDeepSearch={() => setDeepSearch((v) => !v)}
        activeMode={activeMode}
        onChangeMode={(m) => setActiveMode(m)}
        showInspector={showInspector}
        onToggleInspector={() => setShowInspector((v) => !v)}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onOpenImport={() => setShowImport(true)}
        onOpenAvatarPicker={() => setShowAvatarPicker(true)}
        onSetReferencePhoto={async (url) => {
          if (!activePersona) return;
          await handleSavePersonaPatch({
            profile: {
              ...activePersona.profile,
              referenceImageUrl: url,
            },
          });
        }}
        isRefiningReference={Boolean(
          activePersona && refiningRefSlugs[activePersona.slug]
        )}
        onRefineReferencePortrait={async (sourceUrl) => {
          if (!activePersona) return;
          await handleRefineReferencePortrait(activePersona.slug, {
            sourceImageUrl: sourceUrl,
            mode: "manual",
          });
        }}
      />

      {streamNotice && (
        <StreamNoticeBar
          notice={streamNotice}
          onRetry={
            streamNotice.retryable &&
            !streaming &&
            messages.length > 0 &&
            streamNotice.channel === currentDraftKey &&
            // 群里这一轮没有能换掉的回复时（比如刚建群的开场），没有可以重发的内容
            (!activeGroupId || messages[messages.length - 1].role === "user" || (regenerableReplyId(messages) && !lastTurnCreatedBot(messages)))
              ? () => {
                  setStreamNotice(null);
                  if (messages[messages.length - 1]?.role === "assistant") {
                    void handleRegenerate();
                  } else {
                    // 断线时后台可能已经写完并存下回复：带上标记，换掉它而不是再多一条
                    void runStreamRequest(messages, activeMode, { regenerate: true });
                  }
                }
              : undefined
          }
          onOpenSettings={
            streamNotice.kind === "degraded" && needsSettingsFix(streamNotice.code)
              ? () => {
                  setStreamNotice(null);
                  setShowSettings(true);
                }
              : undefined
          }
          onClose={() => setStreamNotice(null)}
        />
      )}
      </div>

      {showInspector && (
        <>
        {/* 窄屏（< 1024px）右侧栏盖在聊天上面：手机全屏、平板从右侧滑出；点空白处关闭 */}
        <div
          aria-hidden="true"
          onClick={inspectorClose}
          className="lg:hidden fixed inset-0 z-40 bg-[var(--surface-overlay,rgba(0,0,0,0.32))] backdrop-blur-[2px] animate-fade-in"
        />
        <div className="fixed inset-y-0 right-0 z-50 flex w-full sm:w-auto shadow-[var(--popover-shadow,0_20px_50px_rgba(0,0,0,0.22))] lg:static lg:z-auto lg:shadow-none">
        <RightInspector
          key={`inspector-${activePersona?.slug || "default"}`}
          persona={activePersona}
          isStreaming={Boolean(streaming)}
          autoNudgeEnabled={autoNudgeEnabled}
          onToggleAutoNudge={inspectorToggleAutoNudge}
          thinkMode={thinkMode}
          onToggleThink={inspectorToggleThink}
          deepSearch={deepSearch}
          onToggleDeepSearch={inspectorToggleDeepSearch}
          activeMode={activeMode}
          onChangeMode={inspectorChangeMode}
          onSavePersonaPatch={inspectorSavePersonaPatch}
          onAddCorrection={inspectorAddCorrection}
          onTriggerProactive={inspectorTriggerProactive}
          onRefreshPersona={inspectorRefreshPersona}
          onPersonaUpdated={storePersona}
          onOpenMessage={inspectorOpenMessage}
          isRefiningReference={Boolean(
            activePersona && refiningRefSlugs[activePersona.slug]
          )}
          refineReferenceNotice={
            activePersona ? refineRefNotice[activePersona.slug] : null
          }
          latestGrowthNotice={
            activePersona ? growthNoticeBySlug[activePersona.slug] : null
          }
          onDismissGrowthNotice={inspectorDismissGrowthNotice}
          onReportGrowth={inspectorReportGrowth}
          onRefineReferencePortrait={inspectorRefineReferencePortrait}
          hasUnreadMoments={Boolean(
            activePersona && unreadMomentsBySlug[activePersona.slug]
          )}
          momentsRefreshSignal={
            activePersona ? momentsRefreshSignalBySlug[activePersona.slug] || 0 : 0
          }
          onClearUnreadMoments={handleClearUnreadMoments}
          onMomentsFeedLoaded={handleMomentsFeedLoaded}
          onOpenAvatarPicker={inspectorOpenAvatarPicker}
          onClose={inspectorClose}
        />
        </div>
        </>
      )}

      <CreateBotModal
        isOpen={showCreateBot}
        onClose={() => setShowCreateBot(false)}
        onCreated={async (created) => {
          await loadPersonaList();
          if (created?.slug) {
            setActiveSlug(created.slug);
          }
        }}
      />

      <CreateGroupModal
        open={showCreateGroup}
        personas={personas.filter((p) => !p.isMaster && p.slug !== "master-bot")}
        onClose={() => setShowCreateGroup(false)}
        onCreate={handleCreateGroup}
      />

      <AvatarPickerModal
        key={`avatar-picker-${activePersona?.slug || "default"}`}
        isOpen={showAvatarPicker}
        persona={activePersona}
        onClose={() => setShowAvatarPicker(false)}
        onSave={handleSavePersonaPatch}
      />

      {showHistory && displayPersona && (
        <HistoryPanel
          key={`${historyChat.key}-${showHistory.focus?.id ?? ""}`}
          target={historyChat.target}
          title={historyChat.title}
          initialFocusId={showHistory.focus?.id}
          onRestore={(id) => handleRestoreHistory({ slug: activeSlug, ...historyChat.target }, id)}
          onClose={() => setShowHistory(null)}
        />
      )}
      {showFavorites && (
        <FavoritesPanel
          onOpen={(item) => {
            setShowFavorites(false);
            // 先切到那个聊天，看完关掉就停在原处的聊天里
            if ("groupId" in item.target) {
              if (activeGroupId !== item.target.groupId) sidebarSelectGroup(item.target.groupId);
            } else if (activeGroupId || activeSlug !== item.target.slug) {
              sidebarSelectPersona(item.target.slug);
            }
            setShowHistory({ focus: item });
          }}
          onRemoved={(item) => {
            const clear = (list: ConversationMessage[]) =>
              list.map((m) => (m.id === item.id ? { ...m, favoritedAt: undefined } : m));
            channel.setMessages(clear);
            channel.setOlderMessages((prev) => prev && { ...prev, messages: clear(prev.messages) });
          }}
          onClose={() => setShowFavorites(false)}
        />
      )}
      {showMyMoments && (
        <MyMomentsPanel
          personas={personas.filter((p) => !p.isMaster && p.slug !== "master-bot")}
          refreshKey={myMomentsVersion}
          onClose={() => setShowMyMoments(false)}
        />
      )}
      {showRecap && (
        <RecapPanel
          personas={personas.filter((p) => !p.isMaster && p.slug !== "master-bot")}
          initialSlug={activeSlug}
          onOpenMessage={(persona, id) => {
            setShowRecap(false);
            if (activeGroupId || activeSlug !== persona.slug) sidebarSelectPersona(persona.slug);
            setShowHistory({ focus: { id, target: { slug: persona.slug }, chatTitle: persona.name } });
          }}
          onClose={() => setShowRecap(false)}
        />
      )}
      <CommandPalette
        isOpen={showCommandPalette}
        onClose={() => setShowCommandPalette(false)}
        personas={personas}
        activeSlug={activeSlug}
        onSelectPersona={handleSelectPersona}
        onChangeMode={(m) => setActiveMode(m)}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={() => setShowSettings(true)}
        onOpenFavorites={() => setShowFavorites(true)}
        onOpenMyMoments={() => setShowMyMoments(true)}
        onOpenRecap={() => setShowRecap(true)}
        onOpenCreateBot={() => setShowCreateBot(true)}
      />

      <ImportModal
        isOpen={showImport}
        onClose={() => setShowImport(false)}
        onSuccess={async (res) => {
          await loadPersonaList();
          if (res?.slug) {
            setActiveSlug(res.slug);
          }
          setShowImport(false);
        }}
      />

      <SettingsModal
        isOpen={showSettings}
        onClose={() => {
          setShowSettings(false);
          setRestoreRequest(null);
        }}
        restoreRequest={restoreRequest}
      />
      <DataDamageNotice
        checkKey={activeGroupId ?? activeSlug}
        onRestore={(request) => {
          setRestoreRequest(request);
          setShowSettings(true);
        }}
      />
    </div>
    </>
  );
}
