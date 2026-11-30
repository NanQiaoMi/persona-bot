import { describe, expect, it } from "vitest";
import { buildMessageTimeline } from "@/lib/chat/message-timeline";
import type { ConversationMessage } from "@/lib/storage/types";

function msg(
  id: string,
  timestamp: string,
  overrides: Partial<ConversationMessage> = {}
): ConversationMessage {
  return { id, role: "assistant", content: id, timestamp, ...overrides };
}

const base = "2026-12-01T10:00:00.000Z";

function at(minutes: number): string {
  return new Date(new Date(base).getTime() + minutes * 60_000).toISOString();
}

const alice = { slug: "alice", name: "Alice" };
const bob = { slug: "bob", name: "Bob" };

describe("buildMessageTimeline", () => {
  it("空列表返回空数组", () => {
    expect(buildMessageTimeline([])).toEqual([]);
  });

  it("首条消息显示时间分隔线并开启新组", () => {
    const [entry] = buildMessageTimeline([msg("m1", at(0))]);
    expect(entry).toEqual({
      showTimeDivider: true,
      continuation: false,
      runKey: "m1",
    });
  });

  it("同一角色 5 分钟内连续发言归为同组", () => {
    const timeline = buildMessageTimeline([
      msg("m1", at(0), { fromBot: alice }),
      msg("m2", at(1), { fromBot: alice }),
      msg("m3", at(4), { fromBot: alice }),
    ]);
    expect(timeline.map((e) => e.showTimeDivider)).toEqual([true, false, false]);
    expect(timeline.map((e) => e.continuation)).toEqual([false, true, true]);
    expect(timeline.map((e) => e.runKey)).toEqual(["m1", "m1", "m1"]);
  });

  it("超过 5 分钟重新显示时间线并断组", () => {
    const timeline = buildMessageTimeline([
      msg("m1", at(0), { fromBot: alice }),
      msg("m2", at(6), { fromBot: alice }),
    ]);
    expect(timeline[1].showTimeDivider).toBe(true);
    expect(timeline[1].continuation).toBe(false);
    expect(timeline[1].runKey).toBe("m2");
  });

  it("换人发言断组", () => {
    const timeline = buildMessageTimeline([
      msg("m1", at(0), { fromBot: alice }),
      msg("m2", at(1), { fromBot: bob }),
    ]);
    expect(timeline[1].continuation).toBe(false);
    expect(timeline[1].runKey).toBe("m2");
  });

  it("用户消息和系统提示都不参与连续分组", () => {
    const timeline = buildMessageTimeline([
      msg("m1", at(0), { fromBot: alice }),
      msg("u1", at(1), { role: "user", fromBot: undefined }),
      msg("s1", at(2), { systemTip: true, fromBot: alice }),
      msg("m2", at(3), { fromBot: alice }),
    ]);
    expect(timeline.map((e) => e.continuation)).toEqual([false, false, false, false]);
    expect(timeline[1].runKey).toBe("u1");
    expect(timeline[2].runKey).toBe("s1");
    expect(timeline[3].runKey).toBe("m2");
  });

  it("强制断点前断开，之后重新连续", () => {
    const timeline = buildMessageTimeline(
      [
        msg("m1", at(0), { fromBot: alice }),
        msg("m2", at(1), { fromBot: alice }),
        msg("m3", at(2), { fromBot: alice }),
      ],
      { forcedBreakBeforeId: "m2" }
    );
    expect(timeline.map((e) => e.continuation)).toEqual([false, false, true]);
    expect(timeline.map((e) => e.runKey)).toEqual(["m1", "m2", "m2"]);
  });

  it("没有 id 的消息用位置生成组 key", () => {
    const timeline = buildMessageTimeline([
      msg("", at(0), { fromBot: alice }),
      msg("", at(1), { fromBot: alice }),
    ]);
    expect(timeline[0].runKey).toBe("run-0");
    expect(timeline[1].runKey).toBe("run-0");
    expect(timeline[1].continuation).toBe(true);
  });

  it("时间戳缺失时只按首条规则处理，不误判断点", () => {
    const timeline = buildMessageTimeline([
      msg("m1", "", { fromBot: alice }),
      msg("m2", "", { fromBot: alice }),
    ]);
    expect(timeline[0].showTimeDivider).toBe(true);
    expect(timeline[1].showTimeDivider).toBe(false);
    expect(timeline[1].continuation).toBe(true);
  });
});
