import { readNewMessage, stopReading } from "@/lib/ui/read-aloud";
import { useCallback, useRef, useState } from "react";
import type { StreamNotice } from "../StreamNoticeBar";
import { DATES_CHANGED } from "@/lib/ui/dates-changed";
import { showToast } from "@/lib/ui/feedback";
import { draftKey } from "@/lib/chat/drafts";
import { needsSettingsFix } from "@/lib/llm/upstream-error";
import {
  channelKey,
  fetchChannelMessages,
  historyAfterWaiting,
  postChatStream,
  requestStopTurn,
  toRequestMessage,
} from "@/lib/chat/switch-sync";
import type {
  ConversationMessage,
  PendingFollowup,
  PersonaMode,
} from "@/lib/storage/types";
import { createFrameBatcher } from "@/lib/chat/frame-batcher";
import { applyStreamPayload, type StreamingState } from "@/lib/chat/stream-state";
import type { ChatChannel } from "./useChatChannel";
import type { useMessageBurst } from "./useMessageBurst";
import type { usePersonaData } from "./usePersonaData";
import type { useMomentUpdates } from "./useMomentUpdates";
import type { useReferencePortrait } from "./useReferencePortrait";
import type { useMediaRecovery } from "./useMediaRecovery";
import type { useGroupList } from "./useGroupList";

/** 发起一轮回复并接收流式内容；出错提示与停止 */
export function useStreamRequest(
  channel: ChatChannel,
  deps: Pick<ReturnType<typeof useMessageBurst>, "clearScheduledFollowup"> &
    { deepSearch: boolean; thinkMode: boolean } &
    Pick<ReturnType<typeof usePersonaData>, "setPersonaBySlug" | "activePersona" | "loadActivePersonaDetail" | "loadPersonaList"> &
    Pick<ReturnType<typeof useMomentUpdates>, "momentCheckTimersRef" | "checkMomentsUpdate"> &
    Pick<ReturnType<typeof useReferencePortrait>, "handleRefineReferencePortrait"> &
    Pick<ReturnType<typeof useMediaRecovery>, "requestMediaRecover"> &
    Pick<ReturnType<typeof useGroupList>, "loadGroups">
) {
  const {
    activeSlugRef,
    activeGroupIdRef,
    streamSessionIdRef,
    streamAbortRef,
    clientInflightCountByChannelRef,
    idleNudgeCountRef,
    setStreaming,
    applyServerMessages,
    setMessages,
    followupTimerRef,
  } = channel;
  const {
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
  } = deps;
  // channel：出错的是哪个聊天。切到别处后仍可看到提示，但不能在别的聊天里重试
  const [streamNotice, setStreamNotice] = useState<(StreamNotice & { channel: string }) | null>(null);
  const streamNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showStreamNotice = useCallback((notice: StreamNotice) => {
    if (streamNoticeTimerRef.current) clearTimeout(streamNoticeTimerRef.current);
    streamNoticeTimerRef.current = null;
    setStreamNotice({
      ...notice,
      channel: draftKey({ slug: activeSlugRef.current, groupId: activeGroupIdRef.current }),
    });
    // 要去设置里改的问题一直显示到你处理或关掉；临时问题几秒后自动消失
    if (needsSettingsFix(notice.code)) return;
    streamNoticeTimerRef.current = setTimeout(() => {
      setStreamNotice(null);
      streamNoticeTimerRef.current = null;
    }, 8000);
  }, [activeGroupIdRef, activeSlugRef]);

  const handleStopStreaming = () => {
    stopReading();
    const target = { slug: activeSlugRef.current, groupId: activeGroupIdRef.current };
    const sessionId = streamSessionIdRef.current;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    void (async () => {
      // 请求刚发出、服务端还没登记这一轮时会停不到，隔一下再试；期间你又发了新消息就不再试
      for (let i = 0; i < 4 && streamSessionIdRef.current === sessionId; i += 1) {
        if (await requestStopTurn(target)) return;
        await new Promise((r) => setTimeout(r, 300));
      }
    })();
  };

  const runStreamRequest = async (
    historyToSend: ConversationMessage[],
    modeToUse: PersonaMode,
    options?: {
      requestPhoto?: boolean;
      requestSticker?: boolean;
      mentionedSlug?: string;
      deepSearchOverride?: boolean;
      kickoff?: boolean;
      regenerate?: boolean;
      /** 改了重发：history 最后一条是改过的话，这里是原来那句 */
      editOf?: ConversationMessage;
    }
  ) => {
    const mySessionId = ++streamSessionIdRef.current;
    stopReading();
    const requestSlug = activeSlugRef.current;
    const requestGroupId = activeGroupIdRef.current;
    const isCurrentSession = () =>
      streamSessionIdRef.current === mySessionId &&
      activeGroupIdRef.current === requestGroupId &&
      (Boolean(requestGroupId) || activeSlugRef.current === requestSlug);
    const isSameChannel = () =>
      activeGroupIdRef.current === requestGroupId &&
      (Boolean(requestGroupId) || activeSlugRef.current === requestSlug);
    const reqKey = channelKey({ slug: requestSlug, groupId: requestGroupId });
    clientInflightCountByChannelRef.current[reqKey] =
      (clientInflightCountByChannelRef.current[reqKey] || 0) + 1;

    clearScheduledFollowup();
    idleNudgeCountRef.current = 0;
    // 开关打开 / 快捷入口指定 → 本条强制联网；开关关着 → 不传，让服务端按消息内容判断要不要自动搜
    const useDeepSearch: boolean | undefined =
      options?.deepSearchOverride ?? (deepSearch ? true : undefined);

    setStreamNotice(null);
    setStreaming({
      isSearching: Boolean(useDeepSearch),
      thought: "",
      thoughtDurationMs: 0,
      isStreamingThought: thinkMode,
      reply: "",
      bursts: [],
      mediaCards: [],
    });

    try {
      const controller = new AbortController();
      streamAbortRef.current = controller;
      const res = await postChatStream(
        async (attempt) => {
          let history = historyToSend;
          if (attempt > 0 && !options?.editOf) {
            // 上一轮还在后台写：边等边把它写好的部分显示出来，并带进这次的上下文
            const latest = await fetchChannelMessages({ slug: requestSlug, groupId: requestGroupId });
            if (latest && isCurrentSession()) applyServerMessages(reqKey, latest, false);
            history = historyAfterWaiting(historyToSend, latest);
          }
          return {
            slug: requestSlug,
            groupId: requestGroupId || undefined,
            kickoff: options?.kickoff,
            regenerate: options?.regenerate,
            editOf: options?.editOf && { id: options.editOf.id, at: options.editOf.timestamp },
            mentionedSlug: requestGroupId ? undefined : options?.mentionedSlug,
            messages: history.map(toRequestMessage),
            mode: modeToUse,
            thinkMode,
            deepSearch: useDeepSearch,
            requestPhoto: options?.requestPhoto,
            requestSticker: options?.requestSticker,
          };
        },
        { signal: controller.signal }
      );

      if (!res.ok || !res.body) {
        const errBody = (await res.json().catch(() => null)) as {
          code?: string;
          message?: string;
          error?: string;
          retryable?: boolean;
        } | null;
        if (isCurrentSession()) {
          const fallbackMessage =
            res.status === 409
              ? "当前对话仍在生成中，请稍候完成后再发送"
              : res.status === 413
                ? "消息内容过大，请精简后再发送"
                : res.status === 400
                  ? "请求内容格式有误，请检查后重试"
                  : "服务暂时不可用，请稍后重试";
          showStreamNotice({
            kind: "error",
            code: errBody?.code,
            message: errBody?.message || errBody?.error || fallbackMessage,
            retryable: options?.editOf
              ? false
              : typeof errBody?.retryable === "boolean"
                ? errBody.retryable
                : res.status === 409 || res.status >= 500,
          });
        }
        return;
      }

      const reader = res.body.getReader();
      if (!isCurrentSession()) {
        void reader.cancel().catch(() => {});
      }
      const decoder = new TextDecoder();
      // 流式更新按帧合并：每帧最多重画一次
      // 切到别的会话后，还没提交的更新直接丢掉，不会串到新会话
      const streamBatch = createFrameBatcher<StreamingState | null>((update) => {
        if (isCurrentSession()) setStreaming(update);
      });
      let buffer = "";
      let finalMessage: ConversationMessage | null = null;
      // 本轮所有消息（群聊里照片 / 表情包可能挂在任意一位成员的消息上）
      let turnMessages: ConversationMessage[] = [];
      let pendingFollowup: PendingFollowup | undefined;
      const committedIds = new Set<string>();

      while (isCurrentSession()) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!isCurrentSession()) {
          void reader.cancel().catch(() => {});
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() || "";

        for (const block of blocks) {
          const lines = block.split("\n");
          const eventLine = lines.find((l) => l.startsWith("event: "));
          const eventName = eventLine ? eventLine.slice(7).trim() : "";
          const dataLine = lines.find((l) => l.startsWith("data: "));
          if (!dataLine) continue;

          try {
            const payload = JSON.parse(dataLine.slice(6));
            if (!isCurrentSession()) continue;
            if (eventName === "error" || payload.type === "error") {
              showStreamNotice({
                kind: "error",
                code: typeof payload.code === "string" ? payload.code : undefined,
                message:
                  typeof payload.message === "string" && payload.message
                    ? payload.message
                    : "生成回复时遇到临时异常，请稍后重试",
                retryable: Boolean(payload.retryable) && !options?.editOf,
              });
              continue;
            }
            if (eventName === "degraded" || payload.type === "degraded") {
              if (payload.reason && payload.reason !== "no_key") {
                showStreamNotice({
                  kind: "degraded",
                  code: typeof payload.reason === "string" ? payload.reason : undefined,
                  message:
                    typeof payload.message === "string" && payload.message
                      ? payload.message
                      : "模型服务暂不可用，已切换为离线演示回复",
                  retryable: true,
                });
              }
              continue;
            }
            if (payload.type === "dates") {
              showToast(payload.text);
              window.dispatchEvent(new Event(DATES_CHANGED));
              continue;
            }
            if (payload.type === "emotion") {
              setPersonaBySlug((prev) =>
                prev[requestSlug]
                  ? {
                      ...prev,
                      [requestSlug]: {
                        ...prev[requestSlug],
                        emotionState: payload.emotionState,
                        intimacy: payload.intimacy,
                      },
                    }
                  : prev
              );
            } else if (payload.type === "message_part" && payload.message) {
              const partMsg = payload.message as ConversationMessage;
              if (!committedIds.has(partMsg.id)) readNewMessage(partMsg, requestSlug);
              committedIds.add(partMsg.id);
              setMessages((prev) =>
                prev.some((m) => m.id === partMsg.id) ? prev : [...prev, partMsg]
              );
              const responderName =
                partMsg.fromBot?.name || activePersona?.name || "对方";
              streamBatch.push((prev) => applyStreamPayload(prev, payload, responderName));
              // 这一段已落成正式消息：和 setMessages 同一拍提交，避免一帧里正文出现两次
              streamBatch.flush();
            } else if (payload.type === "done" && payload.message) {
              finalMessage = payload.message as ConversationMessage;
              turnMessages = Array.isArray(payload.messages)
                ? (payload.messages as ConversationMessage[])
                : [finalMessage];
              if (payload.followup) {
                pendingFollowup = payload.followup as PendingFollowup;
              }
            } else if (payload.type !== "message_part") {
              streamBatch.push((prev) => applyStreamPayload(prev, payload));
            }
          } catch {
            // Ignore malformed chunk
          }
        }
      }

      if (isCurrentSession()) streamBatch.flush();
      else streamBatch.cancel();

      if (finalMessage && isCurrentSession()) {
        if (!committedIds.has(finalMessage.id)) {
          readNewMessage(finalMessage, requestSlug);
          setMessages((prev) =>
            prev.some((m) => m.id === finalMessage!.id)
              ? prev
              : [...prev, finalMessage!]
          );
        }

        // Check silently after turn completes if the persona autonomously posted a new moment
        const turnSlug = requestSlug;
        momentCheckTimersRef.current.forEach((t) => clearTimeout(t));
        momentCheckTimersRef.current = [
          setTimeout(() => {
            void checkMomentsUpdate(turnSlug, { markUnreadIfChanged: true });
          }, 4000),
          setTimeout(() => {
            void checkMomentsUpdate(turnSlug, { markUnreadIfChanged: true });
          }, 12000),
        ];

        // Trigger non-blocking background image/sticker generation for any pending cards
        const cardSources = turnMessages.length > 0 ? turnMessages : [finalMessage];
        cardSources.forEach((sourceMsg) => (sourceMsg.mediaCards || []).forEach((card, cardIndex) => {
          if (
            (card.type === "sticker" || card.type === "photo") &&
            card.status === "generating"
          ) {
            const targetMessageId = sourceMsg.id;
            // 群聊：用发图那位成员的形象生成，结果写回群聊记录；单聊 @提及 时区分频道与形象归属
            const targetChannelSlug = requestGroupId
              ? sourceMsg.fromBot?.slug || requestSlug
              : requestSlug;
            const targetPersonaSlug =
              !requestGroupId && sourceMsg.fromBot?.slug ? sourceMsg.fromBot.slug : undefined;
            const visualSlug = targetPersonaSlug || targetChannelSlug;
            void fetch("/api/media/generate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                slug: targetChannelSlug,
                ...(targetPersonaSlug ? { personaSlug: targetPersonaSlug } : {}),
                messageId: targetMessageId,
                cardIndex,
                kind: card.type,
                caption: card.caption,
                groupId: requestGroupId || undefined,
              }),
            })
              .then((r) => r.json())
              .then((resData) => {
                if (resData?.success && resData.card) {
                  if (isSameChannel()) {
                    setMessages((prevMsgs) =>
                      prevMsgs.map((m) => {
                        if (m.id !== targetMessageId) return m;
                        const updated = [...(m.mediaCards || [])];
                        updated[cardIndex] = {
                          ...updated[cardIndex],
                          ...resData.card,
                        };
                        return { ...m, mediaCards: updated };
                      })
                    );
                  }
                  if (
                    resData.autoLockedReference &&
                    activeSlugRef.current === visualSlug
                  ) {
                    void loadActivePersonaDetail(visualSlug);
                  }
                  if (resData.shouldRefineReference && resData.sourcePhotoUrl) {
                    void handleRefineReferencePortrait(visualSlug, {
                      sourceImageUrl: resData.sourcePhotoUrl,
                      expectedCurrentRef: resData.sourcePhotoUrl,
                      mode: "auto",
                    });
                  }
                } else if (isSameChannel()) {
                  void requestMediaRecover(
                    requestGroupId ? { groupId: requestGroupId } : { slug: requestSlug }
                  );
                }
              })
              .catch(() => {
                if (!isSameChannel()) return;
                setMessages((prevMsgs) =>
                  prevMsgs.map((m) => {
                    if (m.id !== targetMessageId) return m;
                    const updated = [...(m.mediaCards || [])];
                    if (updated[cardIndex]) {
                      updated[cardIndex] = {
                        ...updated[cardIndex],
                        status: "error",
                        errorHint: "刚刚信号不太好，照片没发出去",
                      };
                    }
                    return { ...m, mediaCards: updated };
                  })
                );
                void requestMediaRecover(
                  requestGroupId ? { groupId: requestGroupId } : { slug: requestSlug }
                );
              });
          }
        }));
        // Schedule autonomous delayed follow-up if the model chose [FOLLOWUP: delaySec | content]
        if (pendingFollowup && pendingFollowup.content) {
          const scheduledSlug = requestSlug;
          const scheduledFollowup = pendingFollowup;
          const delayMs =
            Math.max(5, Math.min(120, scheduledFollowup.delaySec || 8)) * 1000;
          followupTimerRef.current = setTimeout(() => {
            followupTimerRef.current = null;
            if (activeSlugRef.current !== scheduledSlug || activeGroupIdRef.current) return;
            void fetch("/api/chat/followup", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                slug: scheduledSlug,
                content: scheduledFollowup.content,
                fromBot: scheduledFollowup.fromBot,
              }),
            })
              .then((r) => r.json())
              .then((resData) => {
                if (
                  resData?.success &&
                  resData.message &&
                  activeSlugRef.current === scheduledSlug &&
                  !activeGroupIdRef.current
                ) {
                  setMessages((prevMsgs) => [
                    ...prevMsgs,
                    resData.message as ConversationMessage,
                  ]);
                  readNewMessage(resData.message as ConversationMessage, scheduledSlug);
                  void loadPersonaList();
                }
              })
              .catch(() => {
                // Ignore background followup failure
              });
          }, delayMs);
        }
      }
      await (requestGroupId ? loadGroups() : loadPersonaList());
      if (finalMessage?.groupInvite) {
        await loadGroups();
      }
      // 这一轮主 bot 建了新 Bot：侧栏角色列表（群里建的还有群成员）要跟上
      if (turnMessages.some((m) => m.botCreated) || finalMessage?.botCreated) {
        await Promise.all([loadPersonaList(), loadGroups()]);
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        console.error("Streaming chat error:", error);
        if (isCurrentSession()) {
          showStreamNotice({
            kind: "error",
            message: "网络连接中断，回复未能完成，请稍后重试",
            // 改过的话会留在编辑框里，从那里重发；这里的重试只会重发原话
            retryable: !options?.editOf,
          });
        }
      }
    } finally {
      const nextCount = (clientInflightCountByChannelRef.current[reqKey] || 1) - 1;
      if (nextCount <= 0) delete clientInflightCountByChannelRef.current[reqKey];
      else clientInflightCountByChannelRef.current[reqKey] = nextCount;
      if (streamSessionIdRef.current === mySessionId) {
        streamAbortRef.current = null;
        setStreaming(null);
      }
    }
  };

  return { runStreamRequest, handleStopStreaming, streamNotice, setStreamNotice };
}
