import type { MediaCard, SearchResultItem } from "@/lib/storage/types";

/** 正在生成的这一轮在界面上的进度 */
export interface StreamingState {
  isSearching: boolean;
  searchQuery?: string;
  searchResults?: SearchResultItem[];
  statusText?: string;
  thought: string;
  thoughtDurationMs?: number;
  isStreamingThought: boolean;
  reply: string;
  bursts?: string[];
  mediaCards?: MediaCard[];
}

/** 服务端推来的一条流式事件；字段随 type 不同而不同 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type StreamPayload = { type?: string } & Record<string, any>;

/**
 * 收到一条流式事件后，界面进度该变成什么样。与进度无关的事件原样返回。
 * responderName：群聊里刚说完一段、还有下一段时，用来显示「XX 正在输入...」。
 */
export function applyStreamPayload(
  prev: StreamingState | null,
  payload: StreamPayload,
  responderName = "对方"
): StreamingState | null {
  if (!prev) return prev;
  switch (payload.type) {
    case "status":
      return { ...prev, statusText: payload.text };
    case "search":
      return {
        ...prev,
        isSearching: payload.status === "searching",
        searchQuery: payload.query,
        searchResults: payload.results,
      };
    case "thought":
      return {
        ...prev,
        isSearching: false,
        thought: payload.fullThought,
        thoughtDurationMs: payload.durationMs,
        isStreamingThought: true,
      };
    case "media":
      return Array.isArray(payload.mediaCards)
        ? { ...prev, statusText: undefined, mediaCards: payload.mediaCards as MediaCard[] }
        : prev;
    case "reply":
      return {
        ...prev,
        isSearching: false,
        isStreamingThought: false,
        statusText: undefined,
        reply: payload.fullReply,
        bursts: Array.isArray(payload.bursts) ? payload.bursts : prev.bursts,
      };
    case "message_part":
      // 这一段已落成正式消息：清空进度，等下一段
      return {
        ...prev,
        isSearching: false,
        isStreamingThought: false,
        thought: "",
        thoughtDurationMs: 0,
        searchQuery: undefined,
        searchResults: undefined,
        reply: "",
        bursts: [],
        statusText: payload.hasMore ? `${responderName} 正在输入...` : undefined,
      };
    default:
      return prev;
  }
}
