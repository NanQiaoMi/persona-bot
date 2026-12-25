import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, PUT } from '@/app/api/groups/[id]/memory/route';
import { executeAmbientScene } from '@/lib/group/ambient-orchestrator';
import { refreshGroupMemory, saveGroupMemory } from '@/lib/group/group-memory';
import { executeGroupTurn } from '@/lib/group/group-orchestrator';
import { executeGrokChatTurn } from '@/lib/grok/stream-orchestrator';
import { resolveLlmConfig } from '@/lib/llm/client';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage, GroupChat } from '@/lib/storage/types';

const llm = resolveLlmConfig({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9/v1' });
const NOTE = '- 群主下个月要去敦煌';
const NOW = new Date(2026, 11, 23, 20);
const chat = (from: number, n: number): ConversationMessage[] =>
  Array.from({ length: n }, (_, k) => {
    const i = from + k;
    return {
      id: `g${i}`, role: i % 2 ? 'assistant' : 'user', timestamp: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
      content: i === 0 ? '我下个月准备去敦煌看壁画' : `随便聊聊今天的事 ${i}`,
      ...(i % 2 ? { fromBot: { slug: 'xia-you', name: '夏柚' } } : {}),
    };
  });

let group: GroupChat;
let bodies: Array<{ stream?: boolean; messages: Array<{ content: string }> }>;
let summarize: () => Promise<string>;
const summaryOf = async () => (await storageRepo.getGroupMemory(group.id)).summary;
const summaryCalls = () => bodies.filter((b) => !b.stream && b.messages[0].content.includes('旧摘要'));
const systemPrompts = () => bodies.filter((b) => b.stream).map((b) => b.messages[0].content);
const ctx = () => ({ params: Promise.resolve({ id: group.id }) });
const put = (body: object) => PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }), ctx());

beforeEach(async () => {
  await storageRepo.listPersonas();
  await storageRepo.saveSettings({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9/v1' });
  group = await storageRepo.createGroup({ name: '旅行群', memberSlugs: ['xia-you', 'lu-xi'] });
  bodies = [];
  summarize = async () => NOTE;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    if (body.stream) {
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '好呀' } }] })}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    return Response.json({ choices: [{ message: { content: await summarize() } }] });
  });
});
afterEach(() => vi.restoreAllMocks());

describe('整理与使用', { timeout: 30_000 }, () => {
  it('60 条后仍记得开头；写明是谁说的；没攒够不重复整理', async () => {
    await storageRepo.appendGroupMessages(group.id, [
      ...chat(0, 60),
      { id: 'tip', role: 'assistant', content: '夏柚 拍了拍 鹿汐', timestamp: NOW.toISOString(), systemTip: true },
    ]);
    await refreshGroupMemory(group.id, llm);
    const asked = summaryCalls()[0].messages[0].content;
    expect(asked).toContain('群主：我下个月准备去敦煌看壁画');
    expect(asked).toContain('夏柚：随便聊聊');
    expect(asked).not.toContain('拍了拍');
    expect(await summaryOf()).toMatchObject({ text: NOTE, coveredUntilId: 'g29', source: 'llm' });

    await refreshGroupMemory(group.id, llm);
    expect(summaryCalls()).toHaveLength(1);

    await executeGroupTurn({ groupId: group.id, userTurns: [{ content: '大家觉得呢' }], now: NOW, reactionChance: 0 });
    expect(systemPrompts().length).toBeGreaterThan(0);
    for (const p of systemPrompts()) expect(p).toContain('敦煌');
  });

  it('没有模型或模型出错时，用规则记下你说过的话', async () => {
    await storageRepo.appendGroupMessages(group.id, chat(0, 40));
    summarize = async () => { throw new Error('down'); };
    await refreshGroupMemory(group.id, llm);
    expect(await summaryOf()).toMatchObject({ source: 'extractive' });
    expect((await summaryOf())!.text).toContain('群主说过：我下个月准备去敦煌');
  });

  it('群友自己聊起来时也带上', async () => {
    await saveGroupMemory(group.id, NOTE, null);
    const at = new Date(2026, 11, 23, 15);
    await storageRepo.appendGroupMessages(group.id, chat(0, 4));
    const res = await executeAmbientScene({ groupId: group.id, mode: 'idle', userIdleMs: 3600_000, now: at, random: () => 0.5 });
    expect(res.reason && res.ok).toBe(true);
    expect(systemPrompts().some((p) => p.includes('敦煌'))).toBe(true);
  });
});

describe('双向隔离', { timeout: 30_000 }, () => {
  it('单聊的摘要和待关心的事不进群；群里的不进单聊', async () => {
    await storageRepo.updateMemoryState('xia-you', () => ({
      summary: { text: '- 对方偷偷攒钱想辞职', updatedAt: 'x', source: 'llm' },
      pendingTopics: [],
    }));
    await saveGroupMemory(group.id, NOTE, null);
    await executeGroupTurn({ groupId: group.id, userTurns: [{ content: '@夏柚 在吗' }], now: NOW, reactionChance: 0 });
    expect(systemPrompts().length).toBeGreaterThan(0);
    for (const p of systemPrompts()) expect(p).not.toContain('辞职');

    bodies = [];
    await executeGrokChatTurn({ slug: 'xia-you', messages: [{ role: 'user', content: '在吗', timestamp: NOW.toISOString() }], thinkMode: false, deepSearch: false });
    expect(systemPrompts()[0]).toContain('辞职');
    expect(systemPrompts()[0]).not.toContain('敦煌');
  });
});

describe('修改与清空', () => {
  it('能看能改；清空后不会把旧聊天又写回来；期间有更新不直接覆盖', async () => {
    await storageRepo.appendGroupMessages(group.id, chat(0, 60));
    await refreshGroupMemory(group.id, llm);
    const seen = await (await GET(new Request('http://x'), ctx())).json();
    expect(seen.text).toBe(NOTE);

    const edited = await (await put({ text: '群主改去西安了\n- 夏柚负责订票', updatedAt: seen.updatedAt })).json();
    expect(edited.text).toBe('- 群主改去西安了\n- 夏柚负责订票');
    const stale = await put({ text: '', updatedAt: seen.updatedAt });
    expect(stale.status).toBe(409);
    expect((await stale.json()).text).toBe(edited.text);

    expect((await put({ text: '', updatedAt: edited.updatedAt })).status).toBe(200);
    const before = summaryCalls().length;
    await refreshGroupMemory(group.id, llm);
    expect(summaryCalls()).toHaveLength(before);
    expect((await summaryOf())!.text).toBe('');
    // 之后新滑出窗口的照常记，但只看新的
    await storageRepo.appendGroupMessages(group.id, chat(60, 12));
    await refreshGroupMemory(group.id, llm);
    expect(summaryCalls().at(-1)!.messages[0].content).not.toContain('敦煌看壁画');
    expect((await put({ text: '长'.repeat(901), updatedAt: null })).status).toBe(400);
  });

  it('清空群聊时一起收起，恢复后还在，清空后新记的接在后面', async () => {
    await storageRepo.appendGroupMessages(group.id, chat(0, 60));
    await refreshGroupMemory(group.id, llm);
    const id = (await storageRepo.clearGroupConversation(group.id))!;
    expect(await summaryOf()).toBeUndefined();
    await saveGroupMemory(group.id, '清空后的新事', null);
    expect(await storageRepo.restoreGroupConversation(group.id, id)).toBe(true);
    expect((await summaryOf())!.text).toBe(`${NOTE}\n- 清空后的新事`);
  });

  it('整理到一半你清空了聊天、改了记忆或删了群：结果作废', async () => {
    await storageRepo.appendGroupMessages(group.id, chat(0, 60));
    const during = async (act: () => Promise<unknown>) => {
      summarize = async () => { await act(); return NOTE; };
      await refreshGroupMemory(group.id, llm);
    };
    await during(() => saveGroupMemory(group.id, '我写的', null));
    expect((await summaryOf())!.text).toBe('- 我写的');
    await storageRepo.updateGroupMemory(group.id, () => ({}));
    await during(() => storageRepo.clearGroupConversation(group.id));
    expect(await summaryOf()).toBeUndefined();
    await storageRepo.appendGroupMessages(group.id, chat(0, 60));
    await during(() => storageRepo.deleteGroup(group.id));
    expect(await storageRepo.getGroup(group.id)).toBeNull();
    expect(await summaryOf()).toBeUndefined();
  });
});
