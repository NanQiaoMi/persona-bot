/**
 * 群聊的长期记忆：每个群一份滚动摘要，存在群自己的目录里（memory-state.json）。
 * 只由这个群的聊天生成，也只给这个群里的发言用：不进单聊，单聊的摘要也不进群。
 */
import { TRANSCRIPT_WINDOW } from '@/lib/group/director';
import type { LlmConfig } from '@/lib/llm/client';
import { computeNextSummary, planSummaryRefresh } from '@/lib/persona/conversation-summary';
import { storageRepo } from '@/lib/storage/repository';
import type { GroupMemoryState } from '@/lib/storage/types';

export function buildGroupMemoryDirective(state: GroupMemoryState): string {
  const text = state.summary?.text.trim();
  if (!text) return '';
  return [
    '## 这个群里更早聊过的（摘要；最近的聊天在后面的对话里）',
    text,
    '- 这些事群里的人都知道：说到了就自然接上，不要突然复述。分清是谁说的、谁的事。',
  ].join('\n');
}

/** 正在整理的群：一轮还没整理完时不重复开始，下一轮再补 */
const running = new Set<string>();

/** 群聊每轮之后调用；没攒够新消息时什么都不做 */
export async function refreshGroupMemory(groupId: string, llm?: LlmConfig | null): Promise<void> {
  if (running.has(groupId)) return;
  running.add(groupId);
  try {
    const before = (await storageRepo.getGroupMemory(groupId)).summary;
    const summary = await computeNextSummary({
      all: (await storageRepo.getGroupConversation(groupId, 0)).filter((m) => !m.systemTip),
      state: before,
      personaName: '群友',
      llm,
      window: TRANSCRIPT_WINDOW,
      isGroup: true,
    });
    if (!summary) return;
    await storageRepo.updateGroupMemory(groupId, async (cur) => {
      // 整理期间你改过这份记忆，或清空了聊天：这次的结果作废
      const cleared = !(await storageRepo.getGroupConversation(groupId, 0)).some((m) => m.id === summary.coveredUntilId);
      return cleared || cur.summary?.updatedAt !== before?.updatedAt ? cur : { ...cur, summary };
    });
  } finally {
    running.delete(groupId);
  }
}

/**
 * 你自己改这份记忆，空字符串即清空。之前已经整理过的聊天不会再被重新写回来。
 * seenAt 是你打开时看到的更新时间：期间被整理过就先不覆盖，返回最新的。
 */
export async function saveGroupMemory(groupId: string, text: string, seenAt: string | null): Promise<{ ok: boolean; state: GroupMemoryState }> {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const clean = lines.map((l) => (l.startsWith('- ') ? l : `- ${l.replace(/^[-*•]\s*/, '')}`)).join('\n');
  const all = (await storageRepo.getGroupConversation(groupId, 0)).filter((m) => !m.systemTip);
  let ok = true;
  const state = await storageRepo.updateGroupMemory(groupId, (cur) => {
    if ((cur.summary?.updatedAt ?? null) !== seenAt) {
      ok = false;
      return cur;
    }
    // 清空时把滑出窗口的旧消息都算作整理过，否则下一轮又会从头写一遍
    const older = clean ? undefined : planSummaryRefresh(all, null, TRANSCRIPT_WINDOW).toSummarize.at(-1)?.id;
    return {
      ...cur,
      summary: {
        text: clean,
        coveredUntilId: older ?? cur.summary?.coveredUntilId,
        updatedAt: new Date().toISOString(),
        source: 'manual',
      },
    };
  });
  return { ok, state };
}
