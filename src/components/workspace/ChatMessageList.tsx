"use client";
import { thumbUrl } from "@/lib/media/thumb-url";

import { Fragment, memo, useEffect, useMemo, useState, type MouseEvent } from "react";
import {
  ConversationMessage,
  GroupChat,
  PersonaMode,
  PersonaRecord,
  PersonaSummary,
} from "@/lib/storage/types";
import { MascotShapeId } from "./mascot-palette";
import BlobMascot, { getMascotConfigForPersona } from "./BlobMascot";
import {
  GroupMessageRow,
  GroupSystemTip,
  NewMessagesDivider,
} from "./GroupMessageRow";
import BotCreatedCardView from "./BotCreatedCardView";
import PageArtifactCard from "./PageArtifactCard";
import ThoughtSearchTrace from "./ThoughtSearchTrace";
import MediaPendingCard from "./MediaPendingCard";
import MessageActions, { tapRevealsActions } from "./MessageActions";
import { messageSpeech, toggleReading } from "@/lib/ui/read-aloud";
import { useReadingId } from "./hooks/useReadAloud";
import QuoteLine from "./QuoteLine";
import RegeneratePanel from "./RegeneratePanel";
import EditMessagePanel from "./EditMessagePanel";
import { lastTurnHasFavorite } from "@/lib/chat/last-turn";
import { readEditDrafts, writeEditDraft } from "@/lib/chat/edit-draft";
import { channelKey } from "@/lib/chat/switch-sync";
import { GrokMessageBody, formatSmartImTimestamp } from "./chat-message-body";
import { buildMessageTimeline } from "@/lib/chat/message-timeline";
import { AI_BUBBLE_SURFACE, CHAT_SYSTEM_ROW_SPACING } from "./chat-styles";

/** draft：上次没改完、没发成功的那一版，刚点开时没有 */
type EditingState = { at: string; draft: string | null; open: boolean };

export interface LightboxMedia {
  url: string;
  caption: string;
  kind: "photo" | "sticker";
}

interface ChatMessageListProps {
  messages: ConversationMessage[];
  persona: PersonaRecord;
  personas: PersonaSummary[];
  activeGroup?: GroupChat | null;
  newMessagesFromId?: string | null;
  onSelectPersona?: (slug: string) => void;
  onRetryMedia?: (messageId: string, cardIndex: number) => Promise<void>;
  onOpenGroup?: (groupId: string) => void;
  onQuickCorrect: (msgIndex: number, reason: string) => Promise<void>;
  onQuote: (msg: ConversationMessage) => void;
  /** 可以重新生成的那条回复；群聊里、正在回复时为空 */
  regenerableId: string | null;
  activeMode: PersonaMode;
  onRegenerate: (mode: PersonaMode) => void;
  /** 可以改了重发的那句 */
  editableId: string | null;
  /** 正在回复时先不能重发；已经打开的编辑框不收起来 */
  canResend: boolean;
  /** 返回 false 表示没换成 */
  onEditResend: (messageId: string, text: string) => Promise<boolean>;
  onToggleFavorite: (msg: ConversationMessage) => void;
  setLightboxMedia: (media: LightboxMedia | null) => void;
}

const renderGroupBody = (text: string) => <GrokMessageBody content={text} />;

/**
 * 历史消息列表。单独 memo：你打字、AI 流式输出时它的 props 不变，整段列表不会重画。
 * 传进来的回调需要是稳定引用（ChatStage 里用 useStableCallback 包过）。
 */
function ChatMessageList({
  messages,
  persona,
  personas,
  activeGroup,
  newMessagesFromId,
  onSelectPersona,
  onRetryMedia,
  onOpenGroup,
  onQuickCorrect,
  onQuote,
  regenerableId,
  activeMode,
  onRegenerate,
  editableId,
  canResend,
  onEditResend,
  onToggleFavorite,
  setLightboxMedia,
}: ChatMessageListProps) {
  const readingId = useReadingId();
  const [expandedReportsId, setExpandedReportsId] = useState<string | null>(null);
  // 触屏点开了哪条消息的操作
  const [openActionsKey, setOpenActionsKey] = useState<string | null>(null);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  // 正在改的那句；没重发成功时按原话的时间认回来（id 可能换成了服务端的），接着改
  // 每个聊天各记各的，上次没改完的从本机接着来
  const editChannel = channelKey({ slug: persona.slug, groupId: activeGroup?.id });
  const [edits, setEdits] = useState<Record<string, EditingState | null>>(() =>
    Object.fromEntries(Object.entries(readEditDrafts()).map(([key, d]) => [key, { at: d.at, draft: d.text, open: true }]))
  );
  const editing = edits[editChannel] ?? null;
  const setEditing = (next: EditingState | null) => {
    setEdits((prev) => ({ ...prev, [editChannel]: next }));
    if (!next) writeEditDraft(editChannel, null);
  };
  // 聊天气泡右键 / 悬停纠偏「不像 TA」
  const [correctingIdx, setCorrectingIdx] = useState<number | null>(null);
  const [correctionDraft, setCorrectionDraft] = useState("");
  const [correctionState, setCorrectionState] = useState<"idle" | "saving" | "done">("idle");

  const panelOpen = correctingIdx !== null || regeneratingId !== null || Boolean(editing?.open);
  useEffect(() => {
    if (!panelOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setCorrectingIdx(null);
      setRegeneratingId(null);
      setEdits((prev) => ({ ...prev, [editChannel]: null }));
      writeEditDraft(editChannel, null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [panelOpen, editChannel]);

  const toggleActions = (e: MouseEvent<HTMLElement>, key: string) => {
    if (!tapRevealsActions(e)) return;
    setOpenActionsKey((prev) => (prev === key ? null : key));
  };

  const quote = (msg: ConversationMessage) => {
    setOpenActionsKey(null);
    onQuote(msg);
  };

  const toggleFavorite = (msg: ConversationMessage) => {
    setOpenActionsKey(null);
    onToggleFavorite(msg);
  };

  const submitEdit = async (msg: ConversationMessage, text: string) => {
    setOpenActionsKey(null);
    const attempt = { at: msg.timestamp, draft: text, open: false };
    setEditing(attempt);
    const applied = await onEditResend(msg.id, text);
    // 期间又点开了别的就不打扰
    setEdits((prev) =>
      prev[editChannel] === attempt ? { ...prev, [editChannel]: applied ? null : { ...attempt, open: true } } : prev
    );
    if (applied && readEditDrafts()[editChannel]?.at === attempt.at) writeEditDraft(editChannel, null);
  };

  const submitCorrection = async (msgIdx: number, reason: string) => {
    const text = reason.trim();
    if (!text || correctionState === "saving") return;
    setCorrectionState("saving");
    try {
      await onQuickCorrect(msgIdx, text);
      setCorrectionState("done");
      setTimeout(() => {
        setCorrectingIdx(null);
        setCorrectionState("idle");
        setCorrectionDraft("");
      }, 1200);
    } catch {
      setCorrectionState("idle");
    }
  };

  const speak = (id: string, slug: string | undefined, text: string) => {
    setOpenActionsKey(null);
    toggleReading(id, slug || persona.slug, text);
  };

  const mascotCfg = getMascotConfigForPersona(persona.slug, persona.profile);
  const { groupMemberNames, groupAvatarImageOf } = useMemo(() => {
    const members = activeGroup
      ? personas.filter((p) => activeGroup.memberSlugs.includes(p.slug))
      : [];
    return {
      groupMemberNames: members.flatMap((p) => [p.name, p.name.split(/\s+/)[0]]),
      groupAvatarImageOf: (slug: string) =>
        members.find((p) => p.slug === slug)?.profile.avatarImage,
    };
  }, [activeGroup, personas]);

  // 时间分隔线、连续消息与气泡分组共用一套规则，组内气泡在 ChatStage 里统一宽度
  const timeline = useMemo(
    () =>
      buildMessageTimeline(messages, {
        forcedBreakBeforeId: activeGroup ? newMessagesFromId : null,
      }),
    [messages, activeGroup, newMessagesFromId]
  );
  // 你说的话按发送时间认：id 从临时的换成服务端的时不重建这一行，正在改的字和光标都留着
  const userRowKeys = useMemo(() => {
    const seen = new Set<string>();
    return messages.map((m) => {
      if (m.role !== "user" || !m.timestamp || seen.has(m.timestamp)) return null;
      seen.add(m.timestamp);
      return `u-${m.timestamp}`;
    });
  }, [messages]);

  return (
    <>
              {messages.map((msg, idx) => {
                const isUser = msg.role === "user";
                const bursts =
                  !isUser && msg.bursts && msg.bursts.length > 0
                    ? msg.bursts
                    : [msg.content];
                const entry = timeline[idx];
                const showTimeDivider = entry?.showTimeDivider ?? false;

                const timeDividerNode = showTimeDivider ? (
                  <div className={`w-full ${CHAT_SYSTEM_ROW_SPACING} text-center`}>
                    <span className="inline-block px-2.5 py-0.5 rounded-full text-[10.5px] font-medium tracking-[0.02em] text-[var(--text-muted)]/85 type-mono-num select-none">
                      {formatSmartImTimestamp(msg.timestamp)}
                    </span>
                  </div>
                ) : null;

                const newDividerNode =
                  activeGroup && newMessagesFromId && msg.id === newMessagesFromId ? (
                    <NewMessagesDivider />
                  ) : null;

                // 群聊：拍一拍等系统提示居中显示
                if (activeGroup && msg.systemTip) {
                  return (
                    <Fragment key={msg.id || `${msg.timestamp}-${idx}`}>
                      {timeDividerNode}
                      {newDividerNode}
                      <GroupSystemTip text={msg.content} />
                    </Fragment>
                  );
                }

                // 群聊：微信群样式（左侧头像、名字、引用、@ 高亮）
                if (activeGroup && !isUser && msg.fromBot) {
                  const groupContinuation = Boolean(entry?.continuation);
                  return (
                    <Fragment key={msg.id || `${msg.timestamp}-${idx}`}>
                      {timeDividerNode}
                      {newDividerNode}
                      <div className="animate-msg-ai w-full">
                        <GroupMessageRow
                          msg={msg}
                          showHeader={!groupContinuation}
                          memberNames={groupMemberNames}
                          avatarImageOf={groupAvatarImageOf}
                          onSelectPersona={onSelectPersona}
                          renderBody={renderGroupBody}
                          onRetryMedia={onRetryMedia}
                          actionsOpen={openActionsKey === msg.id}
                          onBubbleClick={(e) => toggleActions(e, msg.id)}
                          onQuote={() => quote(msg)}
                          onToggleFavorite={() => toggleFavorite(msg)}
                          onSpeak={() => speak(msg.id, msg.fromBot?.slug, messageSpeech(msg))}
                          speaking={readingId === msg.id}
                          onRegenerate={
                            msg.id === regenerableId
                              ? () => {
                                  setEditing(null);
                                  setRegeneratingId(regeneratingId === msg.id ? null : msg.id);
                                }
                              : undefined
                          }
                          regenerating={msg.id === regenerableId && regeneratingId === msg.id}
                          botCreatedExists={
                            msg.botCreated
                              ? personas.some((p) => p.slug === msg.botCreated!.slug)
                              : undefined
                          }
                        />
                        {msg.id === regenerableId && regeneratingId === msg.id && (
                          <div className="pl-[46px]">
                            <RegeneratePanel
                              isGroup
                              losesFavorite={lastTurnHasFavorite(messages)}
                              currentMode={activeMode}
                              onPick={(mode) => {
                                setRegeneratingId(null);
                                setOpenActionsKey(null);
                                onRegenerate(mode);
                              }}
                              onClose={() => setRegeneratingId(null)}
                            />
                          </div>
                        )}
                      </div>
                    </Fragment>
                  );
                }

                if (isUser) {
                  const userMsgKey = msg.id || `u-${idx}`;
                  const canQuoteOrCopy = Boolean(msg.content.trim() || msg.imageUrl);
                  const canEdit = msg.id === editableId;
                  const editOpen = canEdit && Boolean(editing?.open) && editing?.at === msg.timestamp;
                  return (
                    <Fragment key={userRowKeys[idx] || msg.id || `${msg.timestamp}-${idx}`}>
                      {timeDividerNode}
                      {newDividerNode}
                      <div
                        className="group/msg flex flex-col items-end animate-msg-user"
                      >
                        {msg.imageUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setLightboxMedia({
                                url: msg.imageUrl!,
                                caption: "我发送的图片",
                                kind: "photo",
                              })
                            }
                            className="mb-2 rounded-2xl overflow-hidden border border-[var(--border-hairline)] hover:border-[var(--border-strong)] max-w-xs shadow-[0_2px_10px_rgba(0,0,0,0.06)] dark:shadow-[0_4px_16px_rgba(0,0,0,0.35)] hover:scale-[1.015] transition-interactive cursor-pointer"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={thumbUrl(msg.imageUrl)}
                              alt="用户上传图片"
                              loading="lazy"
                              decoding="async"
                              className="w-full max-h-56 object-cover"
                            />
                          </button>
                        )}
                        <div className="flex items-end justify-end gap-1.5 w-full max-sm:flex-col">
                          {canQuoteOrCopy && (
                            <MessageActions
                              className="max-sm:order-last"
                              markSide="right"
                              copyText={msg.content}
                              open={editOpen || openActionsKey === userMsgKey}
                              onQuote={() => quote(msg)}
                              onEdit={
                                canEdit && (canResend || editOpen)
                                  ? () => {
                                      setCorrectingIdx(null);
                                      setRegeneratingId(null);
                                      setEditing(editOpen ? null : { at: msg.timestamp, draft: null, open: true });
                                    }
                                  : undefined
                              }
                              editing={editOpen}
                              favorited={Boolean(msg.favoritedAt)}
                              onToggleFavorite={() => toggleFavorite(msg)}
                            />
                          )}
                          <div onClick={(e) => toggleActions(e, userMsgKey)} className="max-w-[80%] sm:max-w-[74%] px-4 py-2.5 rounded-[20px] rounded-tr-[6px] bg-[var(--user-capsule)] text-[var(--user-capsule-text)] border border-black/[0.08] dark:border-white/[0.1] shadow-[0_1px_3px_rgba(0,0,0,0.08)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_10px_rgba(0,0,0,0.28)] text-[14px] leading-[1.6] tracking-[-0.006em]">
                            {msg.quote && <QuoteLine quote={msg.quote} className="border-current/30 opacity-70" />}
                            <p className="whitespace-pre-wrap break-words">
                              {msg.content}
                            </p>
                          </div>
                        </div>
                        {editOpen && editing && (
                          <EditMessagePanel
                            savedText={() => {
                              const saved = readEditDrafts()[editChannel];
                              return saved?.at === msg.timestamp ? saved.text : editing.draft;
                            }}
                            onTextChange={(text) =>
                              writeEditDraft(editChannel, text === msg.content ? null : { at: msg.timestamp, text })
                            }
                            canResend={canResend}
                            original={msg.content}
                            losesFavorite={lastTurnHasFavorite(messages)}
                            onSubmit={(text) => void submitEdit(msg, text)}
                            onClose={() => setEditing(null)}
                          />
                        )}
                      </div>
                    </Fragment>
                  );
                }

                const reports = msg.interBotReports || [];
                const reportsOpen = expandedReportsId === msg.id;
                const isContinuation = Boolean(entry?.continuation);
                const visibleBursts = bursts.filter((b) => (b || "").trim());
                const aiMsgKey = msg.id || `a-${idx}`;
                const canRegenerate = Boolean(msg.id) && msg.id === regenerableId;
                const regenerateOpen = canRegenerate && regeneratingId === msg.id;
                const canCorrect = !(msg.isFollowup && !msg.content);

                return (
                  <Fragment key={msg.id || `${msg.timestamp}-${idx}`}>
                    {timeDividerNode}
                    <div
                      className="group/msg flex flex-col items-start animate-msg-ai w-full"
                    >
                    {/* Inter-Bot "N 条消息往来：" Compact Overlapping Chip Bar */}
                    {reports.length > 0 && (
                      <div className="w-full mb-2.5 flex flex-col items-center">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedReportsId(reportsOpen ? null : msg.id)
                          }
                          className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-transparent hover:border-[var(--border-hairline)] hover:bg-[var(--surface-panel)]/85 text-[11.5px] text-[var(--text-secondary)] transition-interactive cursor-pointer"
                        >
                          <span className="type-mono-num">{reports.length} 条消息往来</span>
                          <span className="inline-flex items-center -space-x-1.5">
                            {reports.slice(0, 4).map((rep) => (
                              <span
                                key={rep.slug}
                                className="inline-flex rounded-full ring-2 ring-[var(--bg-primary)]"
                              >
                                <BlobMascot
                                  shape={
                                    (rep.shape as MascotShapeId) || "circle"
                                  }
                                  color={rep.color || "#1683FF"}
                                  size={16}
                                  trackPointer={false}
                                  animated={false}
                                />
                              </span>
                            ))}
                          </span>
                          <span className="type-mono-num font-medium text-[var(--text-primary)]">
                            {reports.length} 个 Bot
                          </span>
                        </button>

                        {reportsOpen && (
                          <div className="mt-2 w-full max-w-[660px] rounded-[16px] border border-[var(--border-hairline)] bg-[var(--surface-card)] shadow-[0_4px_20px_-4px_rgba(0,0,0,0.06)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_8px_24px_-4px_rgba(0,0,0,0.35)] p-3 space-y-2 animate-fade-in">
                            {reports.map((rep) => (
                              <div
                                key={`${msg.id}-${rep.slug}`}
                                className="p-2.5 rounded-[12px] bg-[var(--surface-panel)]/75 border border-[var(--border-hairline)] flex items-start gap-2.5 text-xs"
                              >
                                <BlobMascot
                                  shape={
                                    (rep.shape as MascotShapeId) || "circle"
                                  }
                                  color={rep.color || "#1683FF"}
                                  size={20}
                                  trackPointer={false}
                                  animated={false}
                                />
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold text-[var(--text-primary)]">
                                      {rep.name}
                                    </span>
                                    {onSelectPersona && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onSelectPersona(rep.slug)
                                        }
                                        className="text-[11px] font-medium text-[var(--accent-cyan)] hover:underline cursor-pointer"
                                      >
                                        前往频道 →
                                      </button>
                                    )}
                                  </div>
                                  <p className="text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                                    {rep.summary}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* 群聊：像微信群一样，只在气泡上方显示小头像 + 名字 */}
                    {activeGroup && msg.fromBot && !isContinuation && (
                      <button
                        type="button"
                        onClick={() => onSelectPersona?.(msg.fromBot!.slug)}
                        className="mb-1 inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                        title={`和 ${msg.fromBot.name} 单聊`}
                      >
                        <BlobMascot
                          shape={(msg.fromBot.shape as MascotShapeId) || "circle"}
                          color={msg.fromBot.color || "#1683FF"}
                          size={18}
                          trackPointer={false}
                          animated={false}
                        />
                        <span>{msg.fromBot.name}</span>
                      </button>
                    )}

                    {/* Incoming Relay Header ("消息来自 [mini mascot] {name}") */}
                    {!activeGroup && msg.fromBot && !isContinuation && (
                      <div className="w-full mb-2.5 flex flex-col items-center gap-2">
                        <div className="w-full flex items-center gap-3 text-[10.5px] font-medium tracking-[0.02em] text-[var(--accent-cyan)]">
                          <div className="h-px flex-1 bg-[var(--border-hairline)]" />
                          <span>新</span>
                          <div className="h-px flex-1 bg-[var(--border-hairline)]" />
                        </div>
                        <div className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                          <span>消息来自</span>
                          <BlobMascot
                            shape={
                              (msg.fromBot.shape as MascotShapeId) || "circle"
                            }
                            color={msg.fromBot.color || "#1683FF"}
                            size={16}
                            trackPointer={false}
                            animated={false}
                          />
                          <button
                            type="button"
                            onClick={() => onSelectPersona?.(msg.fromBot!.slug)}
                            className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                          >
                            {msg.fromBot.name}
                          </button>
                        </div>
                      </div>
                    )}

                    <ThoughtSearchTrace
                      thought={msg.thought}
                      thoughtDurationMs={msg.thoughtDurationMs}
                      searchQuery={msg.searchQuery}
                      searchResults={msg.searchResults}
                      personaName={msg.fromBot?.name || persona.name}
                      moodLabel={
                        msg.mood ||
                        persona.emotionState.moodLabel ||
                        persona.emotionState.primary
                      }
                      seedKey={msg.id}
                    />

                    {/* Multi-Bubble IM Style Grok Bot Reply Stack（悬停静默操作栏 / 右键快捷纠偏） */}
                    {visibleBursts.length > 0 && (
                      <div
                        className="flex items-end gap-1.5 w-full max-sm:flex-col max-sm:items-start"
                        onContextMenu={(e) => {
                          // 触屏长按也会触发这里：留给系统选字，操作用点一下气泡打开
                          if (!canCorrect || window.matchMedia("(hover: none)").matches) return;
                          e.preventDefault();
                          setCorrectingIdx(correctingIdx === idx ? null : idx);
                          setCorrectionDraft("");
                          setCorrectionState("idle");
                        }}
                      >
                        <div
                          data-bubble-run={entry?.runKey}
                          onClick={(e) => toggleActions(e, aiMsgKey)}
                          className="max-w-[85%] sm:max-w-[580px] flex flex-col items-stretch gap-4 min-w-0"
                        >
                          {visibleBursts.map((burstText, bIdx) => (
                            <div
                              key={bIdx}
                              className={`max-w-full ${AI_BUBBLE_SURFACE} ${
                                bIdx === 0 && !isContinuation
                                  ? "animate-msg-spring"
                                  : "animate-fade-in"
                              }`}
                            >
                              <GrokMessageBody content={burstText} />
                            </div>
                          ))}
                        </div>

                        <MessageActions
                          copyText={visibleBursts.join("\n")}
                          open={correctingIdx === idx || regenerateOpen || openActionsKey === aiMsgKey}
                          onQuote={() => quote(msg)}
                          onSpeak={() => speak(aiMsgKey, msg.fromBot?.slug, messageSpeech(msg))}
                          speaking={readingId === aiMsgKey}
                          onCorrect={
                            canCorrect
                              ? () => {
                                  setRegeneratingId(null);
                                  setCorrectingIdx(correctingIdx === idx ? null : idx);
                                  setCorrectionDraft("");
                                  setCorrectionState("idle");
                                }
                              : undefined
                          }
                          correcting={correctingIdx === idx}
                          onRegenerate={
                            canRegenerate
                              ? () => {
                                  setCorrectingIdx(null);
                                  setRegeneratingId(regenerateOpen ? null : msg.id);
                                }
                              : undefined
                          }
                          regenerating={regenerateOpen}
                          favorited={Boolean(msg.favoritedAt)}
                          onToggleFavorite={() => toggleFavorite(msg)}
                        />
                      </div>
                    )}

                    {regenerateOpen && (
                      <RegeneratePanel
                        losesFavorite={lastTurnHasFavorite(messages)}
                        currentMode={activeMode}
                        onPick={(mode) => {
                          setRegeneratingId(null);
                          setOpenActionsKey(null);
                          onRegenerate(mode);
                        }}
                        onClose={() => setRegeneratingId(null)}
                      />
                    )}

                    {correctingIdx === idx && (
                      <div className="mt-2 w-full max-w-[420px] rounded-[16px] border border-[var(--border-hairline)] bg-[var(--surface-card)] shadow-[0_6px_24px_-4px_rgba(0,0,0,0.08)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_12px_32px_-4px_rgba(0,0,0,0.45)] p-3.5 space-y-2.5 text-xs animate-fade-in">
                        {correctionState === "done" ? (
                          <div className="text-[var(--accent-teal)] font-medium">已记下，下一轮 TA 就会改</div>
                        ) : (
                          <>
                            <div className="flex items-center justify-between text-[var(--text-secondary)]">
                              <span className="font-medium tracking-[-0.01em] text-[var(--text-primary)]">这句不像 TA？</span>
                              <button
                                type="button"
                                onClick={() => setCorrectingIdx(null)}
                                className="w-5 h-5 rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-interactive cursor-pointer"
                                aria-label="关闭"
                              >
                                ✕
                              </button>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {["太像AI", "太油腻", "表情太多", "太长了", "老是反问", "不是TA会说的话"].map((chip) => (
                                <button
                                  key={chip}
                                  type="button"
                                  disabled={correctionState === "saving"}
                                  onClick={() => void submitCorrection(idx, chip)}
                                  className="px-2.5 py-1 rounded-full bg-[var(--surface-panel)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-interactive cursor-pointer"
                                >
                                  {chip}
                                </button>
                              ))}
                            </div>
                            <div className="flex gap-1.5">
                              <input
                                value={correctionDraft}
                                onChange={(e) => setCorrectionDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                    e.preventDefault();
                                    void submitCorrection(idx, correctionDraft);
                                  }
                                }}
                                placeholder="或者说说 TA 平时会怎么说…"
                                className="flex-1 min-w-0 px-3 py-1.5 rounded-xl bg-[var(--surface-panel)] border border-[var(--border-hairline)] focus:border-[var(--border-strong)] focus:outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-surface"
                              />
                              <button
                                type="button"
                                disabled={!correctionDraft.trim() || correctionState === "saving"}
                                onClick={() => void submitCorrection(idx, correctionDraft)}
                                className="px-3.5 py-1.5 rounded-full bg-[var(--accent-teal)] hover:brightness-105 disabled:opacity-40 text-white font-medium transition-interactive cursor-pointer"
                              >
                                {correctionState === "saving" ? "记录中" : "纠正"}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    {/* Elevated White Interactive "Page" Artifact Card */}
                    {msg.pageCard && <PageArtifactCard card={msg.pageCard} />}

                    {msg.botCreated && (
                      <BotCreatedCardView
                        card={msg.botCreated}
                        exists={personas.some((p) => p.slug === msg.botCreated!.slug)}
                        onOpen={onSelectPersona}
                      />
                    )}

                    {msg.groupInvite && (
                      <button
                        type="button"
                        onClick={() => onOpenGroup?.(msg.groupInvite!.groupId)}
                        className="mt-1.5 w-full max-w-[320px] text-left rounded-[18px] border border-[var(--border-hairline)] bg-[var(--surface-card)] shadow-[0_1px_3px_rgba(0,0,0,0.03)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] px-4 py-3 hover:border-[var(--border-strong)] hover:-translate-y-0.5 transition-interactive cursor-pointer"
                      >
                        <div className="text-[13px] font-semibold tracking-[-0.01em] text-[var(--text-primary)] truncate">
                          群聊 · {msg.groupInvite.name}
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)] truncate">
                          {msg.groupInvite.memberNames.join("、")}
                        </div>
                        <div className="mt-2 text-[12px] font-medium text-[var(--accent-cyan)]">
                          进入群聊 ›
                        </div>
                      </button>
                    )}

                    {/* Multimodal Sticker / Photo / Voice Cards */}
                    {msg.mediaCards && msg.mediaCards.length > 0 && (
                      <div className="mt-2 space-y-2 w-full max-w-md">
                        {msg.mediaCards.map((card, cIdx) => {
                          if (card.type === "sticker") {
                            if (card.imageUrl) {
                              return (
                                <button
                                  key={cIdx}
                                  type="button"
                                  onClick={() =>
                                    setLightboxMedia({
                                      url: card.imageUrl!,
                                      caption: card.caption,
                                      kind: "sticker",
                                    })
                                  }
                                  title={card.caption}
                                  className="group/sticker inline-block rounded-2xl overflow-hidden hover:scale-[1.03] transition-transform cursor-pointer"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={thumbUrl(card.imageUrl)}
                                    alt={card.caption}
                                    loading="lazy"
                                    decoding="async"
                                    className="w-36 h-36 rounded-2xl object-contain"
                                  />
                                </button>
                              );
                            }

                            return (
                              <MediaPendingCard
                                key={cIdx}
                                card={card}
                                name={persona.name}
                                accent={mascotCfg.color}
                                onRetry={onRetryMedia ? () => onRetryMedia(msg.id, cIdx) : undefined}
                              />
                            );
                          }

                          if (card.type === "photo") {
                            if (card.imageUrl) {
                              return (
                                <button
                                  key={cIdx}
                                  type="button"
                                  onClick={() =>
                                    setLightboxMedia({
                                      url: card.imageUrl!,
                                      caption: card.caption,
                                      kind: "photo",
                                    })
                                  }
                                  className="block max-w-[300px] rounded-2xl overflow-hidden border border-[var(--border-hairline)] shadow-[0_2px_10px_rgba(0,0,0,0.06)] dark:shadow-[0_4px_16px_rgba(0,0,0,0.35)] hover:border-[var(--border-strong)] hover:scale-[1.015] transition-interactive cursor-pointer"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={thumbUrl(card.imageUrl)}
                                    alt={card.caption}
                                    loading="lazy"
                                    decoding="async"
                                    className="w-full max-h-72 object-cover"
                                  />
                                </button>
                              );
                            }

                            return (
                              <MediaPendingCard
                                key={cIdx}
                                card={card}
                                name={persona.name}
                                accent={mascotCfg.color}
                                onRetry={onRetryMedia ? () => onRetryMedia(msg.id, cIdx) : undefined}
                              />
                            );
                          }

                          return (
                            <button
                              key={cIdx}
                              type="button"
                              onClick={() =>
                                speak(`${msg.id}-v-${cIdx}`, msg.fromBot?.slug, card.caption)
                              }
                              className="w-full px-3.5 py-2.5 rounded-[16px] bg-[var(--surface-card)] border border-[var(--border-hairline)] shadow-[0_1px_3px_rgba(0,0,0,0.03)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] flex items-center justify-between gap-3 text-left transition-interactive hover:border-[var(--border-strong)] hover:bg-[var(--surface-card-hover)] focus-ring cursor-pointer"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="w-7 h-7 rounded-full bg-[var(--accent-teal)]/12 text-[var(--accent-teal)] flex items-center justify-center text-xs shrink-0">
                                  {readingId === `${msg.id}-v-${cIdx}` ? "🔊" : "▶"}
                                </span>
                                <div className="min-w-0">
                                  <div className="type-mono-num text-xs font-semibold text-[var(--text-primary)]">
                                    语音条 · {card.durationSec || 5}&Prime;
                                  </div>
                                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                                    {card.caption}
                                  </div>
                                </div>
                              </div>
                              <span className="text-[11px] text-[var(--accent-teal)] font-medium shrink-0">
                                {readingId === `${msg.id}-v-${cIdx}` ? "点击停止" : "点击播放"}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {visibleBursts.length === 0 && Boolean(msg.mediaCards?.length) && (
                      <MessageActions
                        className="mt-1"
                        copyText=""
                        open={false}
                        touchVisible
                        favorited={Boolean(msg.favoritedAt)}
                        onToggleFavorite={() => toggleFavorite(msg)}
                      />
                    )}
                    </div>
                  </Fragment>
                );
              })}
    </>
  );
}

export default memo(ChatMessageList);
