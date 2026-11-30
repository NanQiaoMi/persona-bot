import { describe, expect, it } from "vitest";
import {
  BUBBLE_RUN_MAX_WIDTH,
  computeRunTargetWidth,
} from "@/lib/chat/bubble-runs";

describe("computeRunTargetWidth", () => {
  it("单条消息不参与等宽", () => {
    expect(computeRunTargetWidth([123])).toBeNull();
  });

  it("没有有效宽度时不参与等宽", () => {
    expect(computeRunTargetWidth([])).toBeNull();
    expect(computeRunTargetWidth([0, 0])).toBeNull();
    expect(computeRunTargetWidth([0, 321, -5])).toBeNull();
  });

  it("组内统一到最宽一条", () => {
    expect(computeRunTargetWidth([120, 240])).toBe(240);
    expect(computeRunTargetWidth([240, 120, 200])).toBe(240);
  });

  it("超过封顶时统一到 420，长消息在封顶内换行", () => {
    expect(computeRunTargetWidth([500, 100])).toBe(BUBBLE_RUN_MAX_WIDTH);
    expect(computeRunTargetWidth([420.4, 300])).toBe(420);
    expect(computeRunTargetWidth([900, 800])).toBe(BUBBLE_RUN_MAX_WIDTH);
  });

  it("小数向上取整，避免亚像素宽度让文字多折一行", () => {
    expect(computeRunTargetWidth([239.2, 100])).toBe(240);
  });

  it("支持自定义封顶", () => {
    expect(computeRunTargetWidth([500, 100], 300)).toBe(300);
    expect(computeRunTargetWidth([200, 100], 300)).toBe(200);
  });
});
