import type { PersonaRecord, PersonaSummary } from "@/lib/storage/types";

/**
 * 决定聊天区此刻该显示哪个角色，保证永远和「当前选中的角色」一致：
 * 1. 已加载过完整资料（含本次会话里看过的缓存）→ 直接用；
 * 2. 还没加载过 → 用左侧列表里的摘要临时拼一份，只供显示名字/头像/心情，
 *    人格文档、记忆等字段留空，不能拿去编辑保存；
 * 3. 列表里也没有 → null（显示加载占位）。
 * 绝不回退到上一个角色的资料，避免切换瞬间闪出别人的名字。
 */
export function resolveDisplayPersona(
  activeSlug: string,
  personaBySlug: Record<string, PersonaRecord>,
  personas: PersonaSummary[]
): PersonaRecord | null {
  const loaded = personaBySlug[activeSlug];
  if (loaded) return loaded;
  const summary = personas.find((p) => p.slug === activeSlug);
  if (!summary) return null;
  return {
    slug: summary.slug,
    name: summary.name,
    version: summary.version,
    isPreset: summary.isPreset,
    isMaster: summary.isMaster,
    defaultMode: summary.defaultMode,
    profile: summary.profile,
    emotionState: summary.emotionState,
    intimacy: summary.intimacy,
    personaMd: "",
    memoriesMd: "",
    aiProfileMd: "",
    corrections: [],
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
  };
}
