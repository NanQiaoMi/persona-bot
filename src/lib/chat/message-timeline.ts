import type { ConversationMessage } from "@/lib/storage/types";

/** 两条消息间隔超过 5 分钟就重新显示时间分隔线，并断开连续气泡组 */
export const MESSAGE_TIME_BREAK_MS = 5 * 60 * 1000;

export interface MessageTimelineEntry {
  /** 是否在这条消息前显示时间分隔线 */
  showTimeDivider: boolean;
  /** 是否与上一条属于同一个人连续发言（不显示头像/昵称、气泡保持同组形状） */
  continuation: boolean;
  /** 连续气泡组的 key；同组消息在 ChatStage 里统一宽度 */
  runKey: string;
}

export interface MessageTimelineOptions {
  /** 在这条消息前强制断开连续分组（群聊「以下为新消息」分隔线） */
  forcedBreakBeforeId?: string | null;
}

/**
 * 统一计算消息列表的时间分隔、连续消息与气泡分组。
 * 单聊与群聊共用同一套规则，避免两个组件各算一套后逐渐漂移。
 */
export function buildMessageTimeline(
  messages: readonly ConversationMessage[],
  options: MessageTimelineOptions = {}
): MessageTimelineEntry[] {
  const entries: MessageTimelineEntry[] = [];
  let runKey: string | null = null;

  for (let idx = 0; idx < messages.length; idx++) {
    const msg = messages[idx];
    const prev = idx > 0 ? messages[idx - 1] : null;
    const prevTs = prev?.timestamp ? new Date(prev.timestamp).getTime() : 0;
    const currTs = msg.timestamp ? new Date(msg.timestamp).getTime() : 0;
    const showTimeDivider =
      idx === 0 ||
      (prevTs > 0 && currTs > 0 && currTs - prevTs > MESSAGE_TIME_BREAK_MS);
    const forcedBreak = Boolean(
      options.forcedBreakBeforeId && msg.id === options.forcedBreakBeforeId
    );
    const speaker = msg.fromBot?.slug || "";
    const continuation =
      !showTimeDivider &&
      !forcedBreak &&
      msg.role === "assistant" &&
      !msg.systemTip &&
      prev?.role === "assistant" &&
      !prev.systemTip &&
      (prev.fromBot?.slug || "") === speaker;

    if (continuation && runKey) {
      entries.push({ showTimeDivider, continuation, runKey });
    } else {
      runKey = msg.id || `run-${idx}`;
      entries.push({ showTimeDivider, continuation, runKey });
    }
  }

  return entries;
}
