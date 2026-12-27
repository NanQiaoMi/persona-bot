import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/recap/route';
import { buildMonthRecap, isMonth, recapMonths, recapTopics } from '@/lib/chat/recap';
import { parseMemoryItems } from '@/lib/persona/memory-items';
import { cleanRecapNote } from '@/lib/persona/recap-note';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

const SLUG = 'chen-ye';
let n = 0;
const msg = (role: 'user' | 'assistant', content: string, day: number, extra: Partial<ConversationMessage> = {}, month = 12): ConversationMessage => ({
  id: `m${(n += 1)}`,
  role,
  content,
  timestamp: new Date(2026, month - 1, day, 21, 0).toISOString(),
  ...extra,
});
const build = (all: ConversationMessage[], memoriesMd = '', month = '2026-12') =>
  buildMonthRecap({ month, all, memories: parseMemoryItems(memoriesMd), name: '陈野' });

describe('每月统计', () => {
  it('按本地日期算天数和连续天数，不混进别的月份', () => {
    const recap = build([
      msg('user', '月底了', 30, {}, 11),
      msg('user', '在吗', 1),
      msg('assistant', '在', 1),
      msg('user', '早', 3),
      msg('user', '又来了', 4),
      msg('user', '还是我', 4),
      msg('assistant', '主动来找你', 9, { proactive: 'tick' }),
      msg('user', '跨月前最后一句', 31),
      msg('user', '新年好', 1, { timestamp: new Date(2027, 0, 1, 0, 0).toISOString() }),
    ]);
    expect(recap).toMatchObject({ daysInMonth: 31, firstWeekday: 2, activeDays: 4, streak: 2, mine: 5, theirs: 2 });
    expect(recap.perDay[3]).toBe(2);
    // 只有 TA 说话的那天不算你们聊过
    expect(recap.perDay[8]).toBe(0);
  });

  it('日期按页面的时区算，不按服务器的', () => {
    const all = [msg('user', '刚过零点', 1, { timestamp: '2026-11-30T16:30:00.000Z' })];
    expect(recapMonths(all, 'Asia/Shanghai')).toEqual(['2026-12']);
    expect(recapMonths(all, 'UTC')).toEqual(['2026-11']);
    const at = (month: string, timeZone: string) => buildMonthRecap({ month, all, memories: [], name: '陈野', timeZone }).perDay;
    expect(at('2026-12', 'Asia/Shanghai')[0]).toBe(1);
    expect(at('2026-11', 'UTC')[29]).toBe(1);
  });

  it('月份只看你说过话的，新的在前；时间坏掉的消息跳过', () => {
    expect(
      recapMonths([msg('user', 'a', 1, {}, 10), msg('user', 'b', 1), msg('assistant', 'c', 1, {}, 11), msg('user', 'd', 1, { timestamp: '坏了' })])
    ).toEqual(['2026-12', '2026-10']);
    expect(['2026-12', '2026-13', '2026-1', null].map(isMonth)).toEqual([true, false, false, false]);
  });

  it('常聊的：至少三句提到，去掉虚词、网址、笑声和 TA 的名字', () => {
    const texts = [
      '今天又加班，年糕在家等我',
      '年糕年糕年糕',
      '年糕好像胖了 https://example.com/coffee',
      '周末带陈野去看展',
      '陈野你觉得呢，哈哈哈',
      '陈野在吗，哈哈哈',
      '哈哈哈今天好累',
      '只提一次的火锅',
    ];
    expect(recapTopics(texts, ['陈野'])).toEqual([{ word: '年糕', count: 3 }]);
  });

  it('收藏、照片、新记住的事只列当月的；记忆带着原话', () => {
    const recap = build(
      [
        msg('user', '上个月收藏的', 5, { favoritedAt: 'x' }, 11),
        msg('assistant', '这句要留着', 5, { favoritedAt: 'x' }),
        msg('user', '[图片]', 6, { imageUrl: '/api/media/a.png' }),
        msg('assistant', '', 7, { mediaCards: [{ type: 'sticker', caption: 's', imageUrl: '/api/media/s.png' }] }),
      ],
      '## 4. 记住的事\n- [2026/12/3] 养了只猫\n- [2026/11/30] 上个月的事\n- 本来就有的设定'
    );
    expect(recap.favorites.map((f) => f.snippet)).toEqual(['这句要留着']);
    expect(recap.photos).toHaveLength(1);
    expect(recap.memories).toEqual([{ text: '养了只猫' }]);
  });
});

describe('TA 写的一句话', () => {
  let reply = '';
  let prompts: string[] = [];
  let apiKey = 'sk-test';
  const post = (month = '2026-12', slug = SLUG) =>
    POST(new Request('http://localhost/api/recap', { method: 'POST', body: JSON.stringify({ slug, month }) }));
  const get = async (query: string) => (await GET(new Request(`http://localhost/api/recap?${query}`))).json();

  beforeEach(async () => {
    reply = '「这个月你老提年糕，它现在比你还胖吧」';
    prompts = [];
    apiKey = 'sk-test';
    await storageRepo.listPersonas();
    await storageRepo.updateMemoryState(SLUG, () => ({}));
    await storageRepo.saveConversation(SLUG, [
      msg('user', '十一月的秘密', 3, {}, 11),
      msg('user', '年糕又胖了', 3),
      msg('assistant', '少喂点', 3),
    ]);
    const settings = await storageRepo.getSettings();
    vi.spyOn(storageRepo, 'getSettings').mockImplementation(async () => ({
      ...settings,
      llmApiKey: apiKey,
      llmBaseUrl: apiKey ? 'http://127.0.0.1:9999/v1' : 'https://api.example.com/v1',
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        prompts.push(String(init?.body));
        return reply ? Response.json({ choices: [{ message: { content: reply } }] }) : new Response('{}', { status: 401 });
      })
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('只看页面不调用模型；点了才写，写好能再看到，只发当月的聊天', async () => {
    expect(await get(`slug=${SLUG}`)).toMatchObject({ months: ['2026-12', '2026-11'], recap: { month: '2026-12' }, note: null });
    expect(prompts).toHaveLength(0);
    expect((await (await post()).json()).note.text).toBe('这个月你老提年糕，它现在比你还胖吧');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('年糕又胖了');
    expect(prompts[0]).not.toContain('十一月的秘密');
    expect((await get(`slug=${SLUG}&month=2026-12`)).note.text).toContain('年糕');
    expect((await get(`slug=${SLUG}&month=2026-11`)).note).toBeNull();
  });

  it('没写成时保留原来那句，并说明原因', async () => {
    await post();
    reply = '';
    const res = await post();
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain('过会儿再试');
    expect((await get(`slug=${SLUG}`)).note.text).toContain('年糕');
    apiKey = '';
    expect((await post()).status).toBe(409);
  });

  it('清空聊天时一起收走，恢复后还在', async () => {
    await post();
    const cleared = await storageRepo.clearConversation(SLUG);
    expect(await get(`slug=${SLUG}`)).toMatchObject({ months: [], recap: null });
    expect((await storageRepo.getMemoryState(SLUG)).recaps).toBeUndefined();
    await storageRepo.restoreConversation(SLUG, cleared!);
    expect((await get(`slug=${SLUG}`)).note.text).toContain('年糕');
  });

  it('写的时候聊天被清空、又在同月重新聊起来，也不把旧内容存回去', async () => {
    let answer = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((done) => (answer = () => done(Response.json({ choices: [{ message: { content: reply } }] })))))
    );
    const pending = post();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await storageRepo.clearConversation(SLUG);
    await storageRepo.saveConversation(SLUG, [msg('user', '重新开始', 20)]);
    answer();
    expect((await pending).status).toBe(409);
    expect(await get(`slug=${SLUG}`)).toMatchObject({ recap: { mine: 1 }, note: null });
  });

  it('没聊过的月份、主 bot、格式不对都不调用模型', async () => {
    expect((await post('2026-10')).status).toBe(404);
    expect((await post('2026-12', 'master-bot')).status).toBe(404);
    expect((await post('去年')).status).toBe(400);
    expect(prompts).toHaveLength(0);
  });

  it('清理模型夹带的标记，拒答当作没写成', () => {
    expect(cleanRecapNote('<thought>想想</thought>[MOOD: 开心]\n“这个月辛苦了” ')).toBe('这个月辛苦了');
    expect(cleanRecapNote('作为一个AI，我无法提供')).toBe('');
    expect(cleanRecapNote('{}')).toBe('');
  });
});
