import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as stopRoute } from '@/app/api/chat/stop/route';
import { POST as streamRoute } from '@/app/api/chat/stream/route';
import { getInflight } from '@/lib/chat/inflight';
import { editableUserId, lastTurnHasFavorite } from '@/lib/chat/last-turn';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

const SLUG = 'chen-ye';
const T0 = '2026-12-20T10:00:00.000Z';
const T1 = '2026-12-20T10:05:00.000Z';
const user: ConversationMessage = { id: 'u1', role: 'user', content: '晚上吃什么', timestamp: T0 };
const reply = (id: string, extra: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id,
  role: 'assistant',
  content: `旧回复${id}`,
  timestamp: T0,
  ...extra,
});

let upstream: 'ok' | 'down' | 'hang' = 'ok';
let apiKey = 'sk-test';
let bodies: string[] = [];

const post = (url: string, body: unknown) =>
  new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

const edit = (content = '晚上喝什么', extra: object = {}, slug = SLUG) =>
  streamRoute(
    post('/api/chat/stream', {
      slug,
      messages: [{ role: 'user', content, timestamp: T1 }],
      editOf: { id: 'u1', at: T0 },
      thinkMode: false,
      deepSearch: false,
      ...extra,
    })
  );

async function finish(res: Response, slug = SLUG) {
  await res.body!.cancel();
  await vi.waitFor(() => expect(getInflight(`chat:${slug}`)).toBeFalsy(), { timeout: 8000 });
}

const all = (slug = SLUG) => storageRepo.getConversation(slug, 0);
const ids = async () => (await all()).map((m) => m.id);

beforeEach(async () => {
  upstream = 'ok';
  apiKey = 'sk-test';
  bodies = [];
  await storageRepo.listPersonas();
  await storageRepo.updateDates(SLUG, () => []);
  const settings = await storageRepo.getSettings();
  vi.spyOn(storageRepo, 'getSettings').mockImplementation(async () => ({
    ...settings,
    llmApiKey: apiKey,
    llmBaseUrl: apiKey ? 'http://127.0.0.1:9999/v1' : 'https://api.example.com/v1',
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      if (upstream === 'down') throw new TypeError('fetch failed');
      if (upstream === 'hang') {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: '喝酸梅汤' } }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } }
      );
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('改了重发', () => {
  it('新回复成功后，换掉原话和这一轮的旧回复；更早的聊天与 TA 主动来找你的不动', async () => {
    await storageRepo.saveConversation(SLUG, [
      { ...user, id: 'u0', content: '早', timestamp: '2026-12-20T08:00:00.000Z' },
      reply('a0'),
      { ...user, imageUrl: '/api/media/x.png', quote: { id: 'a0', name: '陈野', text: '旧' }, favoritedAt: T0 },
      reply('a1'),
      reply('a2', { isFollowup: true }),
      reply('p1', { proactive: 'tick' }),
    ]);
    await finish(await edit());
    const list = await all();
    expect(list.slice(0, 3).map((m) => m.id)).toEqual(['u0', 'a0', 'p1']);
    // 图片、引用、收藏跟着原话走
    expect(list[3]).toMatchObject({
      role: 'user',
      content: '晚上喝什么',
      timestamp: T1,
      imageUrl: '/api/media/x.png',
      quote: { id: 'a0' },
      favoritedAt: T0,
    });
    expect(list.slice(4).map((m) => m.content).join('')).toContain('酸梅汤');
    expect(list.filter((m) => m.role === 'user')).toHaveLength(2);
    expect(bodies.some((b) => b.includes('晚上喝什么'))).toBe(true);
  });

  it('连不上模型：原话和旧回复都还在，提示说清楚，不塞离线话术', async () => {
    upstream = 'down';
    const before = [user, reply('a1', { isDemoMode: true })];
    await storageRepo.saveConversation(SLUG, before);
    const text = await (await edit('明天8点提醒我吃药')).text();
    expect(text).toContain('原话和原来的回复都还在');
    expect(text).not.toContain('"type":"message_part"');
    expect(await all()).toEqual(before);
    expect(await storageRepo.getDates(SLUG)).toEqual([]);
  });

  it('新回复出来前点停止：原话和旧回复都还在', async () => {
    upstream = 'hang';
    await storageRepo.saveConversation(SLUG, [user, reply('a1')]);
    const res = await edit();
    await vi.waitFor(() => expect(bodies.length).toBeGreaterThan(0), { timeout: 4000 });
    await stopRoute(post('/api/chat/stop', { slug: SLUG }));
    await finish(res);
    expect(await all()).toEqual([user, reply('a1')]);
  });

  it('没配模型：有真回复时不动；原来就是离线回复时可以换', async () => {
    apiKey = '';
    await storageRepo.saveConversation(SLUG, [user, reply('a1')]);
    expect(await (await edit()).text()).toContain('都还在');
    expect(await ids()).toEqual(['u1', 'a1']);

    await storageRepo.saveConversation(SLUG, [user, reply('a1', { isDemoMode: true })]);
    await finish(await edit());
    const list = await all();
    expect(list[0].content).toBe('晚上喝什么');
    expect(list.map((m) => m.id)).not.toContain('a1');
  });

  it('这句之后又聊过别的：不改，也不删后面的聊天', async () => {
    const later = { ...user, id: 'u2', content: '算了睡了', timestamp: T1 };
    await storageRepo.saveConversation(SLUG, [user, reply('a1'), later, reply('a2')]);
    const text = await (await edit()).text();
    expect(text).toContain('EDIT_STALE');
    expect(await ids()).toEqual(['u1', 'a1', 'u2', 'a2']);
  });

  it('页面上的 id 对不上时按时间找到原话；原话根本没存过就当新消息', async () => {
    await storageRepo.saveConversation(SLUG, [user, reply('a1')]);
    await finish(await edit('晚上喝什么', { editOf: { id: 'local', at: T0 } }));
    expect(await ids()).not.toContain('u1');

    await storageRepo.saveConversation(SLUG, [user, reply('a1')]);
    await finish(await edit('在吗', { editOf: { id: 'local', at: '2026-12-20T10:03:00.000Z' } }));
    expect((await ids()).slice(0, 2)).toEqual(['u1', 'a1']);
    expect((await all())[2].content).toBe('在吗');
  });

  it('原话记下的提醒，改了时间就换成新的，不会提醒两次', async () => {
    const said = new Date(Date.now() - 60_000).toISOString();
    await storageRepo.saveConversation(SLUG, [{ ...user, content: '明天8点提醒我吃药', timestamp: said }, reply('a1')]);
    await storageRepo.updateDates(SLUG, () => [
      { id: 'd1', kind: 'reminder', title: '吃药', at: new Date(Date.now() + 9e7).toISOString(), source: { text: '明天8点提醒我吃药', at: said }, createdAt: said },
      { id: 'd2', kind: 'reminder', title: '别的', at: new Date(Date.now() + 9e7).toISOString(), createdAt: said },
    ]);
    await finish(
      await edit('明天9点提醒我吃药', {
        messages: [{ role: 'user', content: '明天9点提醒我吃药', timestamp: new Date().toISOString() }],
        editOf: { id: 'u1', at: said },
      })
    );
    const dates = await storageRepo.getDates(SLUG);
    expect(dates.map((d) => d.title).sort()).toEqual(['别的', '吃药'].sort());
    const med = dates.find((d) => d.title === '吃药')!;
    expect(med.id).not.toBe('d1');
    expect(new Date(med.at!).getHours()).toBe(9);
  });

  it('主 Bot 派活也一样：成功换掉，连不上就都留着', async () => {
    await storageRepo.saveConversation('master-bot', [user, reply('a1')]);
    upstream = 'down';
    expect(await (await edit('大家分别说说晚上喝什么', {}, 'master-bot')).text()).toContain('都还在');
    expect((await all('master-bot')).map((m) => m.id)).toEqual(['u1', 'a1']);

    upstream = 'ok';
    await finish(await edit('大家分别说说晚上喝什么', {}, 'master-bot'), 'master-bot');
    const list = await all('master-bot');
    expect(list.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(list[0].content).toBe('大家分别说说晚上喝什么');
  }, 15_000);

  it('群聊、空内容、格式不对都拒绝', async () => {
    expect((await edit('   ')).status).toBe(400);
    expect((await edit('好', { editOf: 'u1' })).status).toBe(400);
    expect((await edit('好', { groupId: 'g1' })).status).toBe(400);
  });
});

describe('哪句可以改', () => {
  it('只有你说的最后一句；图片占位文字不能改', () => {
    expect(editableUserId([])).toBeNull();
    expect(editableUserId([user, reply('a1'), { ...user, id: 'u2' }, reply('a2')])).toBe('u2');
    expect(editableUserId([{ ...user, content: '[发送了一张图片]' }])).toBeNull();
  });

  it('只看最后一轮里有没有收藏的回复', () => {
    expect(lastTurnHasFavorite([user, reply('a1', { favoritedAt: T0 })])).toBe(true);
    expect(lastTurnHasFavorite([user, reply('a1', { favoritedAt: T0 }), user, reply('a2')])).toBe(false);
    expect(lastTurnHasFavorite([user, reply('p', { favoritedAt: T0, proactive: 'tick' })])).toBe(false);
  });
});
