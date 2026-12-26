import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { splitIntoNaturalMessages } from '@/lib/grok/stream-orchestrator';
import { autoPersistTurnMemory, extractMemorableFacts } from '@/lib/persona/auto-memory';
import { nextEvolutionState, nextReviewBatch, REVIEW_BATCH_MESSAGES, runAutoEvolutionIfDue } from '@/lib/persona/evolution';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';
import { DEFAULT_BACKGROUND_LIMITS } from '@/lib/usage/types';
import sentences from './fixtures/life-facts.json';

const slug = 'lu-xi';
const T0 = Date.now() - 7200_000;
/** 你一句、TA 回两条 */
const talk = (from: number, turns: number): ConversationMessage[] =>
  Array.from({ length: turns }, (_, i) => from + i).flatMap((n) => [
    { id: `u${n}`, role: 'user' as const, content: `第${n}件要紧的事`, timestamp: new Date(T0 + n * 10_000).toISOString() },
    { id: `a${n}`, role: 'assistant' as const, content: '嗯嗯', timestamp: new Date(T0 + n * 10_000 + 1000).toISOString() },
    { id: `b${n}`, role: 'assistant' as const, content: '然后呢', timestamp: new Date(T0 + n * 10_000 + 2000).toISOString() },
  ]);

let seen: number[][];
let reply: () => Response | Promise<Response>;
const ok = () => Response.json({ choices: [{ message: { content: '{"memories":[]}' } }] });
const run = () => runAutoEvolutionIfDue(slug);
const state = async () => (await storageRepo.getPersona(slug))!.evolution;
const chat = (turns: number) => storageRepo.saveConversation(slug, talk(0, turns));

beforeEach(async () => {
  await storageRepo.listPersonas();
  await storageRepo.updatePersona(slug, (p) => ({ ...p, evolution: undefined }));
  await storageRepo.saveSettings({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9/v1', backgroundLimits: DEFAULT_BACKGROUND_LIMITS });
  seen = [];
  reply = ok;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const prompt = JSON.parse(String(init.body)).messages[1].content as string;
    seen.push([...prompt.matchAll(/第(\d+)件/g)].map((m) => Number(m[1])));
    return reply();
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('整理不漏聊天', () => {
  it('8 句全都看得到；看过的不重复看', async () => {
    await chat(8);
    await run();
    expect(seen).toEqual([[0, 1, 2, 3, 4, 5, 6, 7]]);
    await run();
    expect(seen).toHaveLength(1);
    await chat(16);
    await run();
    expect(seen[1]).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it('积压很多时分几轮看完，每轮只调用一次，一句不漏', async () => {
    await chat(60);
    for (let i = 0; i < 6; i += 1) await run();
    expect(new Set(seen.flat()).size).toBeGreaterThanOrEqual(60 - 8);
    expect(seen.length).toBeLessThanOrEqual(5);
    // 剩下不到 8 句的等下次一起
    expect(seen.flat()).toEqual([...Array(Math.max(...seen.flat()) + 1).keys()]);
  });

  it('整理期间你又说的话，留到下次，不会跳过', async () => {
    await chat(8);
    reply = async () => {
      await chat(9);
      return ok();
    };
    await run();
    reply = ok;
    await chat(17);
    await run();
    expect(seen[1][0]).toBe(8);
  });

  it('同一时刻的消息不拆开', () => {
    const same = Array.from({ length: REVIEW_BATCH_MESSAGES + 3 }, (_, i) => ({ id: `${i}`, role: 'user' as const, content: 'x', timestamp: new Date(T0).toISOString() }));
    expect(nextReviewBatch(same, undefined).batch).toHaveLength(same.length);
  });

  it('以前的数据没有新进度：从上次整理的时间接着看', () => {
    const old = { lastEvolvedUserTurn: 5, lastEvolvedAt: new Date(T0 + 45_000).toISOString() };
    expect(nextReviewBatch(talk(0, 8), old)).toMatchObject({ newUserTurns: 3, batch: { length: 9 } });
  });
});

describe('没整理成会补', () => {
  it('连不上：进度不动，隔一阵再试，越隔越久；连上后从原处看起', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    await chat(8);
    reply = () => new Response('', { status: 400 });
    await run();
    await run();
    expect(seen).toHaveLength(1);
    expect(await state()).toMatchObject({ lastEvolvedUserTurn: 0, failures: 1 });
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await run();
    expect(seen).toHaveLength(2);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await run();
    expect(seen).toHaveLength(2);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    reply = ok;
    await run();
    expect(seen[2]).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const done = await state();
    expect(done).toMatchObject({ lastEvolvedUserTurn: 8, pendingSignals: 0 });
    expect(done).not.toHaveProperty('failures');
    expect(done).not.toHaveProperty('retryAt');
  });

  it('答非所问三次就跳过这一批；连不上则一直留着，最多隔 6 小时', () => {
    const batch = talk(0, 2);
    let s = nextEvolutionState(undefined, batch, 'badOutput');
    s = nextEvolutionState(s, batch, 'badOutput');
    expect(s.reviewedUntil).toBeUndefined();
    s = nextEvolutionState(s, batch, 'badOutput');
    expect(s.reviewedUntil).toBe(batch.at(-1)!.timestamp);
    let down = nextEvolutionState(undefined, batch, 'unreachable', T0);
    for (let i = 0; i < 20; i += 1) down = nextEvolutionState(down, batch, 'unreachable', T0);
    expect(down.reviewedUntil).toBeUndefined();
    expect(Date.parse(down.retryAt!) - T0).toBe(6 * 3600_000);
  });

  it('今天的次数用完：留着明天补，不算失败；关掉了：用本机规则看过就算', async () => {
    const memory = (enabled: boolean, dailyMax: number) => storageRepo.saveSettings({ backgroundLimits: { ...DEFAULT_BACKGROUND_LIMITS, memory: { enabled, dailyMax } } });
    await chat(8);
    await run();
    // 今天已经用过至少一次
    await memory(true, 1);
    await chat(16);
    await run();
    const s = await state();
    expect(s?.lastEvolvedUserTurn).toBe(8);
    expect(s?.failures).toBeUndefined();
    expect(Date.parse(s!.retryAt!)).toBeGreaterThan(Date.now());
    await storageRepo.updatePersona(slug, (p) => ({ ...p, evolution: { ...p.evolution!, retryAt: undefined } }));
    await memory(false, 0);
    await run();
    expect((await state())?.lastEvolvedUserTurn).toBe(16);
    expect(seen).toHaveLength(1);
  });
});

describe('本机规则兜住要紧的事', () => {
  const found = (list: string[]) => list.filter((s) => extractMemorableFacts(s).length > 0);
  it('常见说法都认得；普通闲聊、问句、假设、说别人的不误记', () => {
    expect(found(sentences.known)).toEqual(sentences.known);
    expect(found(sentences.ignore)).toEqual([]);
    // 换了说法的（写规则前后各写的三组），认不全，剩下的靠模型
    expect(sentences.unseen.map((l) => found(l).length)).toEqual([20, 11, 12]);
  });

  it('带上后半句；一句话说了两件事都记下', async () => {
    expect(extractMemorableFacts('跟你说，我换工作了，去了一家做游戏的公司')).toEqual(['个人近况：我换工作了，去了一家做游戏的公司']);
    await storageRepo.updatePersona(slug, (p) => ({ ...p, memoriesMd: '# 记忆\n', spec: { ...p.spec!, forgotten: [] } }));
    await autoPersistTurnMemory(slug, '我爸住院了。我下个月搬去成都！', '');
    const { memoriesMd } = (await storageRepo.getPersona(slug))!;
    expect(memoriesMd).toContain('我爸住院了');
    expect(memoriesMd).toContain('搬去成都');
  });
});

it('网址里的问号不断句，正常的问句照样断', () => {
  const url = '[查看冰雪大世界官方购票](https://www.example.com/ticket/harbin-day?lang=zh-CN&x=1)';
  expect(splitIntoNaturalMessages([`门票在这里 ${url} 记得提前买`]).join('')).toContain(url);
  expect(splitIntoNaturalMessages(['你周末真的要去哈尔滨看冰雕吗?那边零下二十多度呢!羽绒服和雪地靴都准备好了没有?我有点担心你会冻坏的，要不要多带一件厚毛衣']).length).toBeGreaterThan(1);
});
