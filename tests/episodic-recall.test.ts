import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildExtractiveSummary, PROMPT_WINDOW } from '@/lib/persona/conversation-summary';
import { buildRecallDirective, mentionedRange, recallEpisodes, worthRecalling } from '@/lib/persona/episodic-recall';
import { executeGrokChatTurn } from '@/lib/grok/stream-orchestrator';
import { executeGroupTurn } from '@/lib/group/group-orchestrator';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';
import { buildRecallHistory, NEVER_DISCUSSED, RECALL_QUESTIONS, SMALL_TALK } from './fixtures/recall-exam';

const now = new Date(2026, 11, 23, 20, 0);
const all = buildRecallHistory(5000, now);
const recall = (q: string, list = all, quotedId?: string) =>
  recallEpisodes(list, q, { skipLast: PROMPT_WINDOW, now, quotedId });
const directive = (q: string, list = all) => buildRecallDirective(recall(q, list), '鹿汐', now);
const msg = (id: string, content: string, at: Date, role: 'user' | 'assistant' = 'user'): ConversationMessage => ({
  id,
  role,
  content,
  timestamp: at.toISOString(),
});

describe('往事考题（合成聊天，约 5000 条）', () => {
  const hits = (set: string) => {
    const qs = RECALL_QUESTIONS.filter((q) => q.set === set);
    return { hit: qs.filter((q) => directive(q.ask).includes(q.answer)).length, total: qs.length };
  };

  it('改动前（最近几条 + 规则摘要）几乎答不出来', () => {
    const before = [
      buildExtractiveSummary('', all.slice(0, -PROMPT_WINDOW)),
      ...all.slice(-PROMPT_WINDOW).map((m) => m.content),
    ].join('\n');
    expect(RECALL_QUESTIONS.filter((q) => before.includes(q.answer)).length).toBeLessThanOrEqual(3);
  });

  it.each(['dev', 'holdout'])('%s：问法和原话有共同的词时，至少找回九成', (set) => {
    const { hit, total } = hits(set);
    expect(hit / total).toBeGreaterThanOrEqual(0.9);
  });

  it('没聊过的事不拿别的往事充数，而是提示想不起来', () => {
    for (const { ask } of NEVER_DISCUSSED) {
      expect(recall(ask).episodes, ask).toEqual([]);
      expect(directive(ask), ask).toContain('不要编造');
    }
  });

  it('日常闲聊不带往事，也不提示想不起来', () => {
    for (const t of SMALL_TALK) expect(directive(t), t).toBe('');
  });
});

describe('recallEpisodes', () => {
  it('同一个问题以前问过几次，仍能把答案找出来', () => {
    const extra = [20, 15, 10].flatMap((d, i) => {
      const at = now.getTime() - d * 86_400_000;
      return [
        msg(`q${i}`, '你还记得我家猫叫什么吗', new Date(at)),
        msg(`p${i}`, '想不起来了，你提醒一下', new Date(at + 1000), 'assistant'),
      ];
    });
    const merged = [...all.slice(0, -PROMPT_WINDOW), ...extra, ...all.slice(-PROMPT_WINDOW)];
    expect(directive('你还记得我家猫叫什么吗', merged)).toContain('年糕');
  });

  it('模型本来就看得到的最近几条不重复给', () => {
    const list = [msg('old', '今天好累', now), msg('new', '我家猫叫年糕', now)];
    expect(recallEpisodes(list, '还记得我家猫叫什么吗', { skipLast: 1, now }).episodes).toEqual([]);
  });

  it('引用了很早以前的一句：直接带上那句的前后文', () => {
    const target = all.find((m) => m.content.includes('手机掉火锅'))!;
    const { episodes } = recall('笑死', all, target.id);
    expect(episodes[0].messages.map((m) => m.content)).toContain('捞出来居然还能用');
  });

  it('只问「昨天聊了什么」时，给昨天的内容', () => {
    const { episodes } = recall('昨天我们聊了什么');
    expect(episodes.length).toBeGreaterThan(0);
    for (const e of episodes) expect(new Date(e.messages.at(-1)!.timestamp).getDate()).toBe(22);
  });

  it('隔了很久的两条不拼成同一段', () => {
    const list = [
      msg('a', '无关的旧话', new Date(2026, 5, 1)),
      msg('b', '我家猫叫年糕', new Date(2026, 8, 1)),
      msg('c', '几个月后的话', new Date(2026, 11, 1)),
    ];
    const { episodes } = recallEpisodes(list, '还记得我家猫叫什么吗', { skipLast: 0, now });
    expect(episodes.map((e) => e.messages.map((m) => m.id))).toEqual([['b']]);
  });

  it('空记录、坏时间不报错', () => {
    expect(recallEpisodes([], '还记得我家猫吗', { skipLast: 16, now }).episodes).toEqual([]);
    const bad = { ...msg('x', '我家猫叫年糕', now), timestamp: '' };
    const res = recallEpisodes([bad], '还记得我家猫叫什么吗', { skipLast: 0, now });
    expect(buildRecallDirective(res, '鹿汐', now)).toContain('日期不详');
  });

  it('带日期与说话人', () => {
    const text = directive('你说过你最喜欢哪部电影');
    expect(text).toContain('鹿汐：我最喜欢的电影是花样年华');
    expect(text).toMatch(/【2026年9月19日，约 3 个月前】/);
  });
});

describe('mentionedRange', () => {
  const day = (t: number) => {
    const d = new Date(t);
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()];
  };
  it('上周按周一到周日算，去年和月份不会算到将来', () => {
    const week = mentionedRange('上周我说的', now)!;
    expect([day(week.from), day(week.to)]).toEqual([[2026, 12, 14], [2026, 12, 21]]);
    expect(day(mentionedRange('去年3月那次', now)!.from)).toEqual([2025, 3, 1]);
    expect(day(mentionedRange('5月份的事', new Date(2026, 1, 1))!.from)).toEqual([2025, 5, 1]);
    expect(mentionedRange('我家猫', now)).toBeNull();
  });
});

describe('接进单聊与群聊（隔离数据目录，模拟模型）', { timeout: 30_000 }, () => {
  afterEach(() => vi.restoreAllMocks());

  async function mockModel() {
    await storageRepo.listPersonas();
    const real = await storageRepo.getSettings();
    vi.spyOn(storageRepo, 'getSettings').mockResolvedValue({
      ...real,
      llmApiKey: 'sk-test-recall',
      llmBaseUrl: 'http://127.0.0.1:9/v1',
    });
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '记得呀' } }] })}\n\ndata: [DONE]\n\n`, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })
    );
    /** 正式生成回复的那几次请求里的系统提示词 */
    return () =>
      spy.mock.calls
        .map(([, init]) => String(init?.body || ''))
        .filter((b) => b.includes('"stream":true'))
        .map((b) => String(JSON.parse(b).messages[0].content));
  }

  async function newPersona(suffix: string, history: ConversationMessage[]) {
    const base = (await storageRepo.listPersonas()).find((p) => !p.isMaster && p.slug !== 'master-bot')!;
    const slug = `recall-${suffix}-${Date.now()}`;
    const full = (await storageRepo.getPersona(base.slug))!;
    await storageRepo.savePersona({ ...full, slug, name: `往事${suffix}`, isPreset: false, profile: { ...full.profile, allowProactive: false } });
    await storageRepo.saveConversation(slug, []);
    await storageRepo.appendMessages(slug, history);
    return slug;
  }

  const secret = (id: string, text: string) => [
    msg(id, text, new Date(2026, 5, 1, 12)),
    ...Array.from({ length: 260 }, (_, i) => msg(`${id}-f${i}`, `随便说说${i}`, new Date(2026, 6, 1, 0, i), i % 2 ? 'assistant' : 'user')),
  ];
  const say = (slug: string, content: string) =>
    executeGrokChatTurn({
      slug,
      messages: [{ role: 'user', content, timestamp: new Date().toISOString() }],
      mode: 'authentic',
      thinkMode: false,
      deepSearch: false,
    });

  it('已归档的原话会进提示词；别的角色聊过的不会；清空后也不再想起', async () => {
    const prompts = await mockModel();
    const a = await newPersona('甲', secret('sa', '我家猫叫年糕'));
    const b = await newPersona('乙', secret('sb', '我养了一盆仙人掌'));

    await say(a, '还记得我家猫叫什么吗');
    expect(prompts().at(-1)).toContain('对方：我家猫叫年糕');

    await say(b, '还记得我家猫叫什么吗');
    expect(prompts().at(-1)).not.toContain('年糕');
    expect(prompts().at(-1)).toContain('一时想不起来');

    await storageRepo.clearConversation(a);
    await say(a, '还记得我家猫叫什么吗');
    expect(prompts().at(-1)).not.toContain('年糕');
  });

  it('读归档出错时照常回复', async () => {
    const prompts = await mockModel();
    const a = await newPersona('丙', secret('sc', '我家猫叫年糕'));
    vi.spyOn(storageRepo, 'getFullConversation').mockRejectedValue(new Error('disk'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reply = await say(a, '还记得我家猫叫什么吗');
    expect(reply.isDemoMode).toBeFalsy();
    expect(prompts().at(-1)).not.toContain('往事（');
  });

  it('群里只翻群自己的记录：不带单聊的私事，单聊也不带群里的', async () => {
    const prompts = await mockModel();
    const a = await newPersona('丁', secret('sd', '我家猫叫年糕'));
    const b = await newPersona('戊', []);
    const group = await storageRepo.createGroup({ name: '往事群', memberSlugs: [a, b] });
    await storageRepo.appendGroupMessages(group.id, secret('sg', '周年聚会定在青岛'));
    const ask = (userText: string) =>
      executeGroupTurn({ groupId: group.id, userTurns: [{ content: userText }], now: new Date(2026, 11, 23, 20), reactionChance: 0 });

    await ask('还记得周年聚会定在哪吗');
    // 另一位可能随机接群友的话，那次请求本来就不带往事，所以不能只看最后一次
    expect(prompts().some((p) => p.includes('周年聚会定在青岛'))).toBe(true);
    const before = prompts().length;
    await ask('还记得我家猫叫什么吗');
    const groupPrompts = prompts().slice(before);
    expect(groupPrompts.length).toBeGreaterThan(0);
    for (const p of groupPrompts) expect(p).not.toContain('年糕');

    await say(a, '还记得周年聚会定在哪吗');
    expect(prompts().at(-1)).not.toContain('青岛');
  });

  it('五千条记录：读盘加查找不超过 100ms', async () => {
    const slug = await newPersona('己', buildRecallHistory(5000, now));
    const times: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      // 量 CPU 时间：测试并行跑时机器很忙，墙钟时间说明不了问题
      const start = process.cpuUsage();
      recall('你还记得我家猫叫什么吗', await storageRepo.getFullConversation(slug));
      const used = process.cpuUsage(start);
      times.push((used.user + used.system) / 1000);
    }
    expect(times.sort((x, y) => x - y)[3]).toBeLessThan(100);
  });
});

it('worthRecalling：没内容的短句不去读盘', () => {
  expect(worthRecalling('在干嘛')).toBe(false);
  expect(worthRecalling('还记得吗')).toBe(true);
  expect(worthRecalling('嗯', 'm1')).toBe(true);
});
