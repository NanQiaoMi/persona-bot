import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autoPersistTurnMemory } from '@/lib/persona/auto-memory';
import { consolidatePersonaEvolution } from '@/lib/persona/evolution';
import { missedVitalFacts, sourceOfFact, sourceOfQuote } from '@/lib/persona/memory-evidence';
import { applyMemoryAction, parseMemoryItems } from '@/lib/persona/memory-items';
import { addMemoryWithRetention, archiveExpiredSchedules, memoryKey } from '@/lib/persona/memory-lifecycle';
import { storageRepo } from '@/lib/storage/repository';

const slug = 'lu-xi';
const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
const chat = [
  { id: 'u1', role: 'user' as const, content: '我下个月就从这家公司走人了，去做机器人', timestamp: at(0) },
  { id: 'a1', role: 'assistant' as const, content: '哇，我也喜欢机器人', timestamp: at(1) },
  { id: 'u2', role: 'user' as const, content: '我妈下周二要做手术，我请假回去', timestamp: at(2) },
  { id: 'u3', role: 'user' as const, content: '叫我小满就行，我每周三去上陶艺课', timestamp: at(3) },
];
const load = async () => (await storageRepo.getPersona(slug))!;
const items = async () => {
  const p = await load();
  return parseMemoryItems(p.memoriesMd, p.spec?.memoryStats);
};

beforeEach(async () => {
  await storageRepo.listPersonas();
  await storageRepo.updatePersona(slug, (p) => ({
    ...p,
    memoriesMd: '# 记忆\n- 旧的一条\n',
    evolution: undefined,
    spec: { ...p.spec!, learned: [], memoryStats: {}, forgotten: [], userImpression: undefined },
  }));
  await storageRepo.saveConversation(slug, chat);
  await storageRepo.saveSettings({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9/v1' });
});
afterEach(() => vi.unstubAllGlobals());

const consolidateWith = async (content: unknown) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] })));
  return consolidatePersonaEvolution(slug, { force: true });
};

describe('记忆的出处', () => {
  it('找得到引文出自哪条：带标签、省略号、跨条都行；找不到只留原话', () => {
    const said = chat.filter((m) => m.role === 'user');
    expect(sourceOfQuote('用户: 我每周三去上陶艺课', said)).toEqual({ quote: '我每周三去上陶艺课', messageId: 'u3' });
    expect(sourceOfQuote('我下个月…去做机器人', said).messageId).toBe('u1');
    expect(sourceOfQuote('完全没说过的话', said)).toEqual({ quote: '完全没说过的话' });
    const long = `${'前面说了很多别的事。'.repeat(20)}我换工作了，去做机器人`;
    expect(sourceOfFact('个人近况：我换工作了，去做机器人', { id: 'x', content: long })).toEqual({ quote: '我换工作了，去做机器人', messageId: 'x' });
  });

  it('模型整理的、本机规则记的都带出处；旧记忆没有，照常显示', async () => {
    await consolidateWith({ memories: [{ text: '用户下个月去机器人公司', quote: '我下个月就从这家公司走人了，去做机器人' }] });
    const all = await items();
    expect(all.find((i) => i.text === '旧的一条')).not.toHaveProperty('source');
    expect(all.find((i) => i.text.includes('机器人公司'))?.source).toEqual({ quote: '我下个月就从这家公司走人了，去做机器人', messageId: 'u1' });
    expect(all.find((i) => i.text.includes('手术'))?.source).toEqual({ quote: '我妈下周二要做手术，我请假回去', messageId: 'u2' });
  });

  it('逐句检查标了要紧、却没写进 memories 的，程序补上并带出处', async () => {
    const long = `${'下班路上堵了很久，车里很闷。'.repeat(12)}其实是因为我外婆上个月走的。后来就到家了。`;
    await storageRepo.saveConversation(slug, [
      { id: 'v1', role: 'user', content: '这药得连着吃半年，抗抑郁的', timestamp: at(0) },
      { id: 'w1', role: 'assistant', content: '我也喜欢海边木栈道', timestamp: at(1) },
      { id: 'v2', role: 'user', content: '香菜我一口都碰不了', timestamp: at(2) },
      { id: 'v3', role: 'user', content: '中午吃了碗面', timestamp: at(3) },
      { id: 'v4', role: 'user', content: long, timestamp: at(4) },
      { id: 'v5', role: 'user', content: '好啊', timestamp: at(5) },
    ]);
    await consolidateWith({
      lines: { 1: '健康：正在吃抗抑郁的药，要吃半年', 2: '忌口：不能吃香菜', 3: '-', 4: '家人：外婆上个月去世', 5: '住处：喜欢海边木栈道', 9: '健康：没有这一句的事' },
      memories: [{ text: '完全不吃香菜', quote: '香菜我一口都碰不了' }],
    });
    const added = (await items()).filter((i) => i.text !== '旧的一条');
    expect(added.map((i) => i.text)).toEqual(['完全不吃香菜', '正在吃抗抑郁的药，要吃半年', '外婆上个月去世']);
    expect(added[1].source).toEqual({ quote: '这药得连着吃半年，抗抑郁的', messageId: 'v1' });
    expect(added[2].source).toEqual({ quote: '其实是因为我外婆上个月走的。', messageId: 'v4' });
  });

  it('一条里说了两件事，补上一件不挤掉另一件；没有标点的长消息，原话也截得到那件事', async () => {
    const long = `${'路上堵了很久车里很闷'.repeat(12)}这药得连着吃半年抗抑郁的${'后来就到家了'.repeat(8)}`;
    await storageRepo.saveConversation(slug, [
      { id: 'v1', role: 'user', content: '我对花生过敏。这药得连着吃半年，抗抑郁的', timestamp: at(0) },
      { id: 'v2', role: 'user', content: '我妈下周二要做手术，我请假回去', timestamp: at(1) },
    ]);
    await consolidateWith({ lines: { 1: '健康：正在吃抗抑郁的药，要吃半年', 2: '家人：妈妈下周二要做手术' }, memories: [] });
    const texts = (await items()).map((i) => i.text);
    expect(texts.some((x) => x.includes('花生过敏'))).toBe(true);
    expect(texts.some((x) => x.includes('抗抑郁'))).toBe(true);
    expect(texts.filter((x) => x.includes('手术'))).toHaveLength(1);
    const [fact] = missedVitalFacts({ 1: '健康：正在吃抗抑郁的药，要吃半年' }, [{ id: 'l', content: long }], []);
    expect(fact.source.quote).toContain('抗抑郁');
    expect(long).toContain(fact.source.quote);
    expect(fact.source.quote.length).toBeLessThanOrEqual(80);
  });

  it('当场已经记过的、你说过不要再记的，不会补第二遍；lines 写坏了也照常整理', async () => {
    await autoPersistTurnMemory(slug, chat[2].content, '');
    const before = (await items()).length;
    await storageRepo.updatePersona(slug, (p) => ({ ...p, spec: { ...p.spec!, forgotten: [{ id: 'f', text: '下个月离开公司去做机器人', at: at(0) }] } }));
    await consolidateWith({ lines: { 1: '工作学业：下个月离开公司去做机器人', 2: '家人：妈妈下周二手术' }, memories: [] });
    expect((await items()).filter((i) => i.text.includes('手术'))).toHaveLength(1);
    expect((await items()).filter((i) => i.text.includes('离开公司'))).toHaveLength(0);
    expect((await items()).length).toBe(before);
    for (const lines of ['坏了', null, ['健康：x'], { 1: 3, x: '健康：在吃药' }]) {
      await consolidateWith({ lines, memories: [{ text: '每周三上陶艺课', quote: '我每周三去上陶艺课' }] });
    }
    expect((await items()).filter((i) => i.text.includes('陶艺课'))).toHaveLength(1);
  });

  it('给模型看的聊天里，你的每句话都有编号，TA 的没有', async () => {
    await consolidateWith({ memories: [] });
    const prompt = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).messages[1].content as string;
    expect(prompt).toContain(`用户[1]: ${chat[0].content}`);
    expect(prompt).toContain(`用户[3]: ${chat[3].content}`);
    expect(prompt).toContain('lines 从 1 到 3 一句都不能跳过');
    expect(sourceOfQuote('用户[3]: 我每周三去上陶艺课', chat.filter((m) => m.role === 'user')).messageId).toBe('u3');
  });

  it('当场记下的指向那条消息；在别人的聊天里被 @ 时只留原话', async () => {
    await autoPersistTurnMemory(slug, `在吗\n${chat[2].content}`, '');
    expect((await items()).find((i) => i.text.includes('手术'))?.source).toEqual({ quote: chat[2].content, messageId: 'u2' });
    await autoPersistTurnMemory(slug, '我对花生过敏', '', 'xia-you');
    expect((await items()).find((i) => i.text.includes('花生'))?.source).toEqual({ quote: '我对花生过敏' });
  });

  it('习惯、对你的观察、称呼都要有出处；没有的不写', async () => {
    await consolidateWith({
      habits: [{ text: '周三晚上不要催用户', quote: '我每周三去上陶艺课' }, { text: '喜欢被夸', quote: '你多夸夸我' }, '每天说晚安'],
      userImpression: {
        nickname: '小满', summary: '忙碌又上进的人',
        observedHabits: [{ text: '每周三上陶艺课', quote: '我每周三去上陶艺课' }, { text: '喜欢机器人玩具', quote: '我也喜欢机器人' }, '爱喝酒'],
      },
    });
    const { spec } = await load();
    expect(spec!.learned.filter((l) => l.kind === 'habit').map((l) => [l.text, l.evidenceMsgIds])).toEqual([['周三晚上不要催用户', ['u3']]]);
    expect(spec!.userImpression).toMatchObject({ nickname: '小满', summary: '忙碌又上进的人', observedHabits: ['每周三上陶艺课'] });
    await consolidateWith({ userImpression: { nickname: '宝贝' } });
    expect((await load()).spec!.userImpression!.nickname).toBe('小满');
  });

  it('只引了一次性的话，不算习惯，也不算对你的观察；没有模型时不靠关键词猜', async () => {
    await storageRepo.saveConversation(slug, [
      { id: 'u1', role: 'user', content: '今天开了三个会，买了杯冰美式', timestamp: at(0) },
      { id: 'u2', role: 'user', content: '又加班到十点，累死', timestamp: at(1) },
      { id: 'u3', role: 'user', content: '我难受的时候你别讲道理', timestamp: at(2) },
    ]);
    const guess = [{ text: '会主动分享日常', quote: '今天开了三个会' }, { text: '难受时先听着，不讲道理', quote: '我难受的时候你别讲道理' }];
    await consolidateWith({ habits: guess, userImpression: { observedHabits: guess } });
    const { spec } = await load();
    expect(spec!.learned.filter((l) => l.kind === 'habit').map((l) => l.text)).toEqual(['难受时先听着，不讲道理']);
    expect(spec!.userImpression!.observedHabits).toEqual(['难受时先听着，不讲道理']);
  });

  it('合并、修改、删除再放回、日程归档，出处都跟着走', () => {
    const source = { quote: '原话', messageId: 'u1' };
    const first = addMemoryWithRetention('', '用户喜欢喝冰美式咖啡', {}, { source });
    const merged = addMemoryWithRetention(first.memoriesMd, '用户很喜欢喝冰美式咖啡', first.stats, { source: { quote: '新的' } });
    expect(parseMemoryItems(merged.memoriesMd, merged.stats).map((i) => i.source)).toEqual([{ quote: '新的' }]);

    const [item] = parseMemoryItems(first.memoriesMd, first.stats);
    const state = { memoriesMd: first.memoriesMd, stats: first.stats, forgotten: [] };
    const step = (s: typeof state, act: Parameters<typeof applyMemoryAction>[1]) => applyMemoryAction(s, act, new Date(), () => 'f1') as typeof state;
    const edited = step(state, { action: 'edit', ...item, text: '换个说法' });
    expect(parseMemoryItems(edited.memoriesMd, edited.stats)[0].source).toEqual(source);
    const deleted = step(state, { action: 'delete', ...item });
    expect(JSON.stringify(deleted.stats)).not.toContain('原话');
    const back = step(deleted, { action: 'restore', id: 'f1' });
    expect(parseMemoryItems(back.memoriesMd, back.stats)[0].source).toEqual(source);

    const plan = addMemoryWithRetention('', '近期日程：明天去体检', {}, { source, dateLabel: '2026/1/1' });
    const archived = archiveExpiredSchedules(plan.memoriesMd, new Date(2026, 1, 1), plan.stats);
    expect(parseMemoryItems(archived.memoriesMd, archived.stats)[0]).toMatchObject({ text: '过往日程：明天去体检', source });
    expect(Object.keys(archived.stats)).toHaveLength(1);
  });

  it('外来数据形状不对时当作没有出处', () => {
    const raw = '- 一条记忆';
    const stats = { [memoryKey(raw)]: { importance: 1, recallCount: 0, source: { quote: { a: 1 } } } } as never;
    expect(parseMemoryItems(raw, stats)[0]).not.toHaveProperty('source');
  });

  it('导出时，旧版本里也不带删掉的记忆的原话', async () => {
    await autoPersistTurnMemory(slug, '我对花生过敏', '');
    await storageRepo.createSnapshot(slug, '测试', '');
    const p = await load();
    const item = (await items()).find((i) => i.text.includes('花生'))!;
    const next = applyMemoryAction({ memoriesMd: p.memoriesMd, stats: p.spec!.memoryStats!, forgotten: [] }, { action: 'delete', ...item }, new Date(), () => 'f');
    if ('error' in next) throw new Error(next.error);
    await storageRepo.updatePersona(slug, (c) => ({ ...c, memoriesMd: next.memoriesMd, spec: { ...c.spec!, memoryStats: next.stats, forgotten: next.forgotten } }));
    const { conversations, ...bundle } = (await storageRepo.exportSoulBundle(slug))!;
    expect(conversations).toBeDefined();
    expect(JSON.stringify(bundle)).not.toContain('花生');
  });
});
