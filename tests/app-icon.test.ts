import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APP_MARK_CREW, buildAppMarkSvg } from "@/lib/brand/app-mark";
import { BUILTIN_MASCOT_PRESETS } from "@/components/workspace/mascot-palette";

const root = path.resolve(__dirname, "..");

describe("应用图标「角色风车」", () => {
  it("四个叶片就是四位内置角色，颜色与吉祥物预设一致", () => {
    expect(APP_MARK_CREW.map((c) => c.slug)).toEqual(["lu-xi", "xia-you", "shen-zhi", "chen-ye"]);
    for (const c of APP_MARK_CREW) expect(c.color).toBe(BUILTIN_MASCOT_PRESETS[c.slug].color);
  });

  it("提交的 src/app/icon.svg 与当前几何同步（改造型后需重跑 node scripts/gen-app-icons.mjs）", () => {
    const onDisk = readFileSync(path.join(root, "src/app/icon.svg"), "utf8").trim();
    expect(onDisk).toBe(buildAppMarkSvg({ adaptive: true, idPrefix: "pb" }));
  });

  it("浏览器标签图标透明底，并在系统深色时把主 bot 换成浅色", () => {
    const svg = buildAppMarkSvg({ adaptive: true, idPrefix: "pb" });
    expect(svg).toContain("prefers-color-scheme: dark");
    const outsideMasks = svg.replace(/<defs>.*<\/defs>/, "");
    expect(outsideMasks).not.toContain("<rect"); // 没有底板
  });

  it("页面内标志用 style 着色，CSS 变量才能生效；多个实例的 mask id 互不冲突", () => {
    const a = buildAppMarkSvg({ idPrefix: "x1", hubColor: "var(--text-primary)" });
    const b = buildAppMarkSvg({ idPrefix: "x2", hubColor: "var(--text-primary)" });
    expect(a).toContain('style="fill:var(--text-primary)"');
    expect(a).not.toContain('fill="var(');
    expect(a).toContain('id="x1-cut"');
    expect(b).not.toContain('id="x1-');
  });
});
