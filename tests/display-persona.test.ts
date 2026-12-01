import { describe, expect, it } from "vitest";
import { resolveDisplayPersona } from "@/lib/persona/display-persona";
import type { PersonaRecord, PersonaSummary } from "@/lib/storage/types";

function summary(slug: string, name: string): PersonaSummary {
  return {
    slug,
    name,
    version: "1",
    isPreset: true,
    defaultMode: "authentic",
    profile: { personalityTags: [] } as unknown as PersonaSummary["profile"],
    emotionState: { primary: "calm" } as unknown as PersonaSummary["emotionState"],
    intimacy: 30,
    lastActive: "",
    createdAt: "",
    updatedAt: "",
  };
}

function record(slug: string, name: string): PersonaRecord {
  return {
    ...summary(slug, name),
    personaMd: `# ${name}`,
    memoriesMd: "",
    aiProfileMd: "",
    corrections: [],
  };
}

describe("resolveDisplayPersona：切换角色不残留上一个角色", () => {
  const list = [summary("lu-xi", "鹿汐"), summary("a-chen", "阿辰")];

  it("切到没加载过的角色时，用列表里的名字，而不是上一个角色的资料", () => {
    const loaded = { "lu-xi": record("lu-xi", "鹿汐") };
    const shown = resolveDisplayPersona("a-chen", loaded, list);
    expect(shown?.slug).toBe("a-chen");
    expect(shown?.name).toBe("阿辰");
    // 临时资料只供显示，人格文档留空
    expect(shown?.personaMd).toBe("");
  });

  it("已加载过的角色直接用完整资料", () => {
    const loaded = { "lu-xi": record("lu-xi", "鹿汐"), "a-chen": record("a-chen", "阿辰") };
    expect(resolveDisplayPersona("a-chen", loaded, list)?.personaMd).toBe("# 阿辰");
  });

  it("列表里也没有时返回 null，不回退到别的角色", () => {
    const loaded = { "lu-xi": record("lu-xi", "鹿汐") };
    expect(resolveDisplayPersona("unknown", loaded, list)).toBeNull();
  });
});
