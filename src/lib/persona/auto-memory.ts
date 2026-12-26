import { extractLifeFacts } from '@/lib/persona/life-facts';
import { sourceOfFact } from '@/lib/persona/memory-evidence';
import { addMemoryWithRetention } from '@/lib/persona/memory-lifecycle';
import { ensurePersonaSpec } from '@/lib/persona/spec';
import { storageRepo } from '@/lib/storage/repository';

const AUTO_MEMORY_HEADING = '## 4. 对话自动沉淀的长期记忆';

/** 「不过敏」「过敏吗」「过敏的人」都不是在说自己过敏 */
const NOT_ALLERGY = /不(?:会|再|怎么)?过敏|过敏(?:吗|么|没|的人)/;

/**
 * 从用户单轮发言中精准识别值得跨天记住的长期信息（偏好、近期日程、个人状态等），过滤闲聊噪声
 */
export function extractMemorableFactFromTurn(
  userText: string,
  assistantReply = ''
): string | null {
  const clean = userText.replace(/\s+/g, ' ').trim();
  if (clean.length < 6 || clean.length > 220) return null;

  // Ignore pure requests directed at generating photos/stickers unless carrying personal preferences
  if (/^(?:发张|来张|给我发|画一张|看看你).{0,16}$/.test(clean)) {
    return null;
  }

  void assistantReply;

  const prefMatch = clean.match(
    /(?:^|[，,。.!?\s])((?:我|平时|最近|其实|一直|特别|很){0,3}(?:最?喜欢|爱吃|爱喝|超爱|最?爱|最讨厌|讨厌|不吃|不喝|对[^，。]{1,8}过敏|习惯|偏好|在追|想买)[^，。！？\n]{2,36})/
  );
  if (prefMatch?.[1]) {
    const val = prefMatch[1].trim().replace(/^[，,\s]+/, '');
    if (val.length >= 4 && !/发张|照片|表情包|靴子/.test(val) && !NOT_ALLERGY.test(val)) {
      return `偏好习惯：${val}`;
    }
  }

  // 过敏很要紧，不能指望模型每次都记得；只认说自己的，问句、否定和说别人的不算
  const allergy = clean.match(
    /(?:^|[，,。.!！?？\s])(?:其实|而且|不过|但是?|还有)?((?:我)?(?:从小|一直|平时|好像)?(?:就|也)?对[^，,。！？\s你他她它]{1,10}过敏)(?![?？])/
  );
  if (allergy && !NOT_ALLERGY.test(clean.slice(clean.indexOf(allergy[1])))) return `偏好习惯：${allergy[1]}`;

  const planMatch = clean.match(
    /(?:^|[，,。.!?\s我])((?:明天|后天|大后天|下周[一二三四五六日天]?|这周末|周末|今晚|今早|待会|过几天|下个月|月底)(?:要|得|去|有|打算|准备|安排了)[^，。！？\n]{2,36})/
  );
  if (planMatch?.[1]) {
    const val = planMatch[1].trim().replace(/^[，,\s]+/, '');
    if (val.length >= 5) {
      return `近期日程：${val}`;
    }
  }

  const identityMatch = clean.match(
    /(?:^|[，,。.!?\s])((?:我叫|我的名字是|我养了|我在[^，。]{1,12}工作|我刚换了|我最近在准备|我感冒了|我发烧了|我刚考完)[^，。！？\n]{1,36})/
  );
  if (identityMatch?.[1]) {
    const val = identityMatch[1].trim().replace(/^[，,\s]+/, '');
    if (val.length >= 4) {
      return `个人近况：${val}`;
    }
  }

  return null;
}

/** 一句话里值得记的事：先看要紧的（健康、家人、变故……），再看偏好和日程 */
export function extractMemorableFacts(userText: string): string[] {
  const facts = extractLifeFacts(userText);
  const other = extractMemorableFactFromTurn(userText);
  const core = other?.replace(/^[^：]{2,6}：/, '');
  if (other && !facts.some((f) => f.includes(core!) || core!.includes(f.replace(/^[^：]{2,6}：/, '')))) facts.push(other);
  return facts;
}

/**
 * 将提取出的长期记忆增量合并写入 memories.md（去重、限容最新 30 条）
 */
export function mergeMemoryIntoMarkdown(
  memoriesMd: string,
  fact: string,
  dateLabel = new Date().toLocaleDateString('zh-CN')
): { updated: boolean; memoriesMd: string } {
  const normalizedFact = fact.trim();
  if (!normalizedFact) return { updated: false, memoriesMd };

  const coreSnippet = normalizedFact.replace(/^[^：:]+[：:]\s*/, '').trim();
  if (
    memoriesMd.includes(normalizedFact) ||
    (coreSnippet.length >= 4 && memoriesMd.includes(coreSnippet))
  ) {
    return { updated: false, memoriesMd };
  }

  const entryLine = `- [${dateLabel}] ${normalizedFact}`;
  const existing = (memoriesMd || '').trimEnd();

  if (!existing.includes(AUTO_MEMORY_HEADING)) {
    const next = existing
      ? `${existing}\n\n${AUTO_MEMORY_HEADING}\n${entryLine}\n`
      : `# 共同记忆\n\n${AUTO_MEMORY_HEADING}\n${entryLine}\n`;
    return { updated: true, memoriesMd: next };
  }

  const idx = existing.indexOf(AUTO_MEMORY_HEADING);
  const before = existing.slice(0, idx + AUTO_MEMORY_HEADING.length);
  const after = existing.slice(idx + AUTO_MEMORY_HEADING.length);

  // Stop before next top-level heading if any exists after AUTO_MEMORY_HEADING
  const nextHeadingMatch = after.match(/\n##\s+/);
  const sectionBody = nextHeadingMatch
    ? after.slice(0, nextHeadingMatch.index)
    : after;
  const rest = nextHeadingMatch ? after.slice(nextHeadingMatch.index) : '';

  const lines = sectionBody
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const capped = [...lines, entryLine].slice(-30);

  const rebuilt = `${before}\n${capped.join('\n')}\n${rest}`.trimEnd() + '\n';
  return { updated: true, memoriesMd: rebuilt };
}

/**
 * 在每轮对话结束后后台静默判断并持久化值得长期记住的用户事实
 */
export async function autoPersistTurnMemory(
  slug: string,
  userText: string,
  assistantReply: string,
  conversationSlug = slug
): Promise<boolean> {
  void assistantReply;
  const facts = extractMemorableFacts(userText);
  if (facts.length === 0) return false;
  // 在别的角色的聊天里被 @ 时只留原话：编号在 TA 自己的聊天里打不开
  const recent = conversationSlug === slug ? await storageRepo.getConversation(slug, 40) : [];
  const sourceFor = (fact: string) =>
    sourceOfFact(
      fact,
      recent.findLast((m) => m.role === 'user' && extractMemorableFacts(m.content).includes(fact)) ?? { content: userText }
    );

  let updated = false;
  await storageRepo.updatePersona(slug, (persona) => {
    const spec = ensurePersonaSpec(persona.personaMd, persona.spec);
    let { memoriesMd } = persona;
    let memoryStats = spec.memoryStats;
    for (const fact of facts) {
      // 按重要度 + 新近度 + 被想起次数淘汰，近义记忆合并为最新表述
      const merged = addMemoryWithRetention(memoriesMd, fact, memoryStats, { forgotten: spec.forgotten, source: sourceFor(fact) });
      if (!merged.updated) continue;
      updated = true;
      memoriesMd = merged.memoriesMd;
      memoryStats = merged.stats;
    }
    return updated ? { ...persona, memoriesMd, spec: { ...spec, memoryStats } } : null;
  });
  return updated;
}
