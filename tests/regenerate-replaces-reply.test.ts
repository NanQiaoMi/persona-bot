import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as stopRoute } from '@/app/api/chat/stop/route';
import { POST as streamRoute } from '@/app/api/chat/stream/route';
import { getInflight } from '@/lib/chat/inflight';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

const SLUG = 'chen-ye';
const T0 = '2026-12-20T10:00:00.000Z';
const user: ConversationMessage = { id: 'u1', role: 'user', content: '晚上吃什么', timestamp: T0 };
const reply = (id: string, extra: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id,
  role: 'assistant',
  content: `旧回复${id}`,
  timestamp: T0,
  ...extra,
});

let upstream: 'ok' | 'down' | 'hang' = 'ok';
let calls = 0;

const post = (url: string, body: unknown) =>
  new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

const regenerate = (extra: object = { regenerate: true }) =>
  streamRoute(
    post('/api/chat/stream', {
      slug: SLUG,
      messages: [{ role: 'user', content: user.content, timestamp: T0 }],
      thinkMode: false,
      deepSearch: false,
      ...extra,
    })
  );

/** 相当于切走：不等打字动画，后台写完 */
async function finish(res: Response) {
  await res.body!.cancel();
  await vi.waitFor(() => expect(getInflight(`chat:${SLUG}`)).toBeFalsy(), { timeout: 8000 });
}

/** 读到「没连上模型」的提示为止 */
async function degradedMessage(res: Response): Promise<string> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    text += value ?? '';
    const line = text.split('\n').find((l, i, all) => l.includes('"type":"degraded"') && i < all.length - 1);
    if (line || done) {
      void reader.cancel();
      return line ? JSON.parse(line.replace(/^data: /, '')).message : '';
    }
  }
}

const ids = async () => (await storageRepo.getConversation(SLUG, 0)).map((m) => m.id);

beforeEach(async () => {
  upstream = 'ok';
  calls = 0;
  await storageRepo.listPersonas();
  const settings = await storageRepo.getSettings();
  vi.spyOn(storageRepo, 'getSettings').mockResolvedValue({
    ...settings,
    llmApiKey: 'sk-test',
    llmBaseUrl: 'http://127.0.0.1:9999/v1',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      if (upstream === 'down') throw new TypeError('fetch failed');
      if (upstream === 'hang') {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }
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

describe('重新生成', () => {
  it('新回复换掉这一轮的全部旧回复，更早的聊天与 TA 主动来找你的消息不动', async () => {
    await storageRepo.saveConversation(SLUG, [
      { ...user, id: 'u0', content: '早' },
      reply('a0'),
      user,
      reply('a1'),
      reply('a2', { isDemoMode: true }),
      reply('a3', { isFollowup: true }),
      reply('p1', { proactive: 'tick' }),
    ]);
    await finish(await regenerate());
    const list = await storageRepo.getConversation(SLUG, 0);
    expect(list.slice(0, 4).map((m) => m.id)).toEqual(['u0', 'a0', 'u1', 'p1']);
    expect(list.slice(4).map((m) => m.content).join('')).toContain('炭火烧烤');
  });

  it('不带标记时照旧追加，不删任何东西', async () => {
    await storageRepo.saveConversation(SLUG, [user, reply('a1')]);
    await finish(await regenerate({}));
    const after = await ids();
    expect(after.slice(0, 2)).toEqual(['u1', 'a1']);
    expect(after.length).toBeGreaterThan(2);
  });

  it('这句话还没存过时（最后存的是别的话），不删上一轮的回复', async () => {
    await storageRepo.saveConversation(SLUG, [{ ...user, id: 'u0', content: '早' }, reply('a0')]);
    await finish(await regenerate());
    expect((await ids()).slice(0, 2)).toEqual(['u0', 'a0']);
  });

  it('重试的不是最后一句（在别处又聊过）：不删后面那句的回复', async () => {
    const later = { ...user, id: 'u2', content: '算了睡了', timestamp: '2026-12-20T11:00:00.000Z' };
    await storageRepo.saveConversation(SLUG, [user, reply('a1'), later, reply('a2')]);
    await finish(await regenerate());
    expect((await ids()).slice(0, 4)).toEqual(['u1', 'a1', 'u2', 'a2']);
  });

  it('连不上模型：离线话术不会换掉原来的真回复', async () => {
    upstream = 'down';
    await storageRepo.saveConversation(SLUG, [user, reply('a1')]);
    const res = await regenerate();
    const notice = await degradedMessage(res.clone());
    expect(notice).toContain('原来的回复还在');
    expect(notice).not.toContain('顶上');
    await finish(res);
    expect(await ids()).toEqual(['u1', 'a1']);
  });

  it('原来就是离线话术，再次离线时只留新的一份', async () => {
    upstream = 'down';
    await storageRepo.saveConversation(SLUG, [user, reply('a1', { isDemoMode: true })]);
    const res = await regenerate();
    expect(await degradedMessage(res.clone())).toContain('离线回复顶上');
    await finish(res);
    const after = await ids();
    expect(after).not.toContain('a1');
    expect(after.length).toBeGreaterThan(1);
  });

  it('新回复出来之前点停止：旧回复还在', async () => {
    upstream = 'hang';
    await storageRepo.saveConversation(SLUG, [user, reply('a1')]);
    const res = await regenerate();
    await vi.waitFor(() => expect(calls).toBeGreaterThan(0), { timeout: 4000 });
    await stopRoute(post('/api/chat/stop', { slug: SLUG }));
    await finish(res);
    expect(await ids()).toEqual(['u1', 'a1']);
  });

  it('即使传入用户消息的 id，也不会删你说过的话', async () => {
    await storageRepo.saveConversation(SLUG, [user, reply('a1')]);
    await storageRepo.replaceReplies(SLUG, ['u1', 'a1'], [reply('b1')]);
    expect(await ids()).toEqual(['u1', 'b1']);
  });
});
