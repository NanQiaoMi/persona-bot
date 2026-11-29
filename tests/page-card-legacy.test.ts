import { describe, expect, it } from "vitest";
import { parseLegacyDoc } from "@/components/workspace/PageArtifactCard";
import type { PageArtifactCardData } from "@/lib/storage/types";

function makeCard(overrides: Partial<PageArtifactCardData> = {}): PageArtifactCardData {
  return {
    id: "page_test",
    title: "测试情报 · 实时情报清单",
    subtitle: "",
    metrics: [
      { value: "6", label: "实时来源", detail: "主信源：联网搜索", tone: "neutral" },
      { value: "LIVE", label: "实时状态", detail: "更新于 11/27 13:01 (Asia/Shanghai)", tone: "rose" },
    ],
    statusNotice: "",
    footerLabel: "页面",
    ...overrides,
  };
}

describe("parseLegacyDoc", () => {
  it("拆出编号条目、锐评与关键词，并去掉重复段落", () => {
    const card = makeCard({
      fullContent: [
        "# 测试情报 · 实时情报清单",
        "",
        "## 核心整理内容",
        "我刚看了一圈，今天是 2026 年 11 月 27 日",
        "",
        "**01｜英伟达暂停部分服务器出货**",
        "",
        "芯片出口管制又升级",
        "",
        "以前大家争谁家的模型更聪明，现在开始争谁能把 AI 真",
        "",
        "以前大家争谁家的模型更聪明，现在开始争谁能把 AI 真正养得起、用得上、赚到钱",
        "",
        "我的锐评：以前管货物，现在管算力",
        "",
        "关键词：GPU、HBM",
        "",
        "以前大家争谁家的模型更聪明，现在开始争谁能把 AI 真正养得起、用得上、赚到钱",
        "",
        "我刚看了一圈，今天是 2026 年 11 月 27 日",
      ].join("\n"),
    });

    const doc = parseLegacyDoc(card);

    expect(doc.itemCount).toBe(1);
    expect(doc.sourceCount).toBe(6);
    expect(doc.date).toBe("11/27 13:01");
    expect(doc.lead).toContain("我刚看了一圈");
    const texts = doc.blocks.filter((b) => b.type === "text").map((b) => b.text);
    expect(texts).toHaveLength(3);
    expect(texts.some((t) => t.endsWith("真正养得起、用得上、赚到钱"))).toBe(true);
    expect(texts.some((t) => t.endsWith("现在开始争谁能把 AI 真"))).toBe(false);
    expect(doc.blocks.find((b) => b.type === "section")).toMatchObject({ num: "01", text: "英伟达暂停部分服务器出货" });
    expect(doc.blocks.find((b) => b.type === "take")).toMatchObject({ text: "以前管货物，现在管算力" });
    expect(doc.blocks.find((b) => b.type === "keywords")).toMatchObject({ text: "GPU、HBM" });
  });

  it("没有全文时用简介兜底，并清掉整理人说明", () => {
    const card = makeCard({
      subtitle:
        "二、今天科技圈真正的三条主线\n把这 8 条新闻放在一起看（由 鹿汐 结合实时信息与人设视角整理，点击底部可展开完整档案）",
    });

    const doc = parseLegacyDoc(card);

    expect(doc.lead).toBe("把这 8 条新闻放在一起看");
    expect(doc.author).toBe("鹿汐");
    expect(doc.blocks[0]).toMatchObject({ type: "subhead", text: "今天科技圈真正的三条主线" });
  });
});
