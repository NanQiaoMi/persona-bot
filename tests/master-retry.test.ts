import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeMasterBotTurn } from '@/lib/grok/master-orchestrator';
import { storageRepo } from '@/lib/storage/repository';

let clock = 0;
let live = true;
/** 每句话一个新时间；重试时用同一个 */
const nextTs = () => new Date(Date.UTC(2026, 11, 20, 10, clock++)).toISOString();
const say = (content: string, timestamp?: string, signal?: AbortSignal, onEvent?: Parameters<typeof executeMasterBotTurn>[1]) =>
  executeMasterBotTurn({
    slug: 'master-bot',
    messages: [{ role: 'user', content, timestamp }],
    thinkMode: false,
    deepSearch: false,
    regenerate: true,
    signal,
  }, onEvent);
const saved = () => storageRepo.getConversation('master-bot', 0);
const roles = async () => (await saved()).map((m) => m.role);

beforeEach(async () => {
  live = true;
  await storageRepo.listPersonas();
  await storageRepo.saveConversation('master-bot', []);
  const settings = await storageRepo.getSettings();
  vi.spyOn(storageRepo, 'getSettings').mockResolvedValue({
    ...settings,
    llmApiKey: 'sk-test',
    llmBaseUrl: 'http://127.0.0.1:9999/v1',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      if (!live) throw new TypeError('fetch failed');
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: '去吃炭火烧烤' } }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } }
      );
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('主控 Bot 重试', { timeout: 30_000 }, () => {
  it('派活汇总：只留新汇总，你说的话不重复，上一轮不动', async () => {
    await say('早', nextTs());
    const ts = nextTs();
    const first = await say('晚上吃什么', ts);
    const second = await say('晚上吃什么', ts);
    const list = await saved();
    expect(list.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(list[3].id).toBe(second.id);
    expect(list.some((m) => m.id === first.id)).toBe(false);

    const slug = second.interBotReports![0].slug;
    const task = (await storageRepo.getConversation(slug, 0)).filter((m) => m.timestamp === ts && m.role === 'user');
    expect(task).toHaveLength(1);
  });

  it('同一句话隔一会儿再说一遍（时间不同）是新的一轮，照常追加', async () => {
    await say('晚上吃什么', nextTs());
    await say('晚上吃什么', nextTs());
    expect(await roles()).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('重试时助手都没连上模型：保留原来的汇总，并说明原因', async () => {
    const ts = nextTs();
    const first = await say('晚上吃什么', ts);
    live = false;
    const events: Array<{ type: string; message?: unknown }> = [];
    await say('晚上吃什么', ts, undefined, (e) => events.push(e));
    const notices = events.filter((e) => e.type === 'degraded');
    expect(notices).toHaveLength(1);
    expect(notices[0].message).toContain('原来的回复还在');
    expect((await saved()).map((m) => m.id).slice(1)).toEqual([first.id]);
  });

  it('重试中途停止：旧汇总还在，你说的话不多存一遍', async () => {
    const ts = nextTs();
    const first = await say('晚上吃什么', ts);
    await expect(say('晚上吃什么', ts, AbortSignal.abort())).rejects.toThrow();
    const list = await saved();
    expect(list).toHaveLength(2);
    expect(list[1].id).toBe(first.id);
  });

  it('建群：群还在就沿用，不建第二个；群删了才重新建', async () => {
    const [a, b] = (await storageRepo.listPersonas()).filter((p) => !p.isMaster && p.slug !== 'master-bot');
    const ts = nextTs();
    const text = `拉个群，让${a.name}和${b.name}聊聊周末去哪玩`;
    const first = await say(text, ts);
    expect(first.groupInvite).toBeTruthy();
    const count = (await storageRepo.listGroups()).length;
    const again = await say(text, ts);
    expect(again.groupInvite?.groupId).toBe(first.groupInvite?.groupId);
    expect(await storageRepo.listGroups()).toHaveLength(count);
    expect(await roles()).toEqual(['user', 'assistant']);

    await storageRepo.deleteGroup(first.groupInvite!.groupId);
    const rebuilt = await say(text, ts);
    expect(rebuilt.groupInvite?.groupId).not.toBe(first.groupInvite?.groupId);
    expect(await roles()).toEqual(['user', 'assistant']);
  });

  it('建 Bot：TA 还在就沿用，不建第二个', async () => {
    live = false;
    const ts = nextTs();
    const text = '帮我建一个嘴硬爱撒娇的深夜搭子，叫重试阿凛';
    const first = await say(text, ts);
    expect(first.botCreated).toBeTruthy();
    const count = (await storageRepo.listPersonas()).length;
    const again = await say(text, ts);
    expect(again.botCreated?.slug).toBe(first.botCreated?.slug);
    expect(await storageRepo.listPersonas()).toHaveLength(count);
    expect(await roles()).toEqual(['user', 'assistant']);
  });
});
