import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as stopRoute } from '@/app/api/chat/stop/route';
import { POST as streamRoute } from '@/app/api/chat/stream/route';
import { getInflight } from '@/lib/chat/inflight';
import { historyAfterWaiting, postChatStream } from '@/lib/chat/switch-sync';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

const SLUG = 'chen-ye';
const KEY = `chat:${SLUG}`;
const MODEL_REPLY = '没过就没过，先吃饭';

let upstreamAborted = false;
let upstreamCalls = 0;

/** 模拟在线模型：delayMs 后才给出整条回复，被中止时像真实 fetch 一样报错 */
function mockLiveModel(delayMs: number) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      upstreamCalls += 1;
      const body = new ReadableStream<Uint8Array>({
        async start(ctrl) {
          let closed = false;
          init?.signal?.addEventListener('abort', () => {
            upstreamAborted = true;
            closed = true;
            ctrl.error(new DOMException('Aborted', 'AbortError'));
          });
          await new Promise((r) => setTimeout(r, delayMs));
          if (closed) return;
          ctrl.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: MODEL_REPLY } }] })}\n\ndata: [DONE]\n\n`
            )
          );
          ctrl.close();
        },
      });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    })
  );
}

function post(url: string, body: unknown) {
  return new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const send = (content: string) =>
  streamRoute(
    post('/api/chat/stream', {
      slug: SLUG,
      messages: [{ role: 'user', content }],
      thinkMode: false,
      deepSearch: false,
    })
  );

async function waitUntil(check: () => boolean, timeoutMs = 4000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('等待超时');
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(async () => {
  upstreamAborted = false;
  upstreamCalls = 0;
  await storageRepo.listPersonas();
  await storageRepo.saveConversation(SLUG, []);
  const settings = await storageRepo.getSettings();
  vi.spyOn(storageRepo, 'getSettings').mockResolvedValue({
    ...settings,
    llmApiKey: 'sk-test',
    llmBaseUrl: 'http://127.0.0.1:9999/v1',
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('切走与停止是两回事', () => {
  it('切走：后台写完，存下的是模型原话，不是离线模板', async () => {
    mockLiveModel(200);
    const res = await send('今天面试没过，有点难受');
    const reader = res.body!.getReader();
    await reader.read();
    await waitUntil(() => upstreamCalls > 0);
    await reader.cancel();
    await waitUntil(() => !getInflight(KEY));

    const replies = (await storageRepo.getConversation(SLUG, 0)).filter((m) => m.role === 'assistant');
    expect(upstreamAborted).toBe(false);
    expect(replies.map((m) => m.content).join('')).toContain('先吃饭');
    expect(replies.some((m) => m.isDemoMode)).toBe(false);
  });

  it('停止：中止上游，只留你说的话，情绪和好感度不变，马上能再发', async () => {
    const before = await storageRepo.getPersona(SLUG);
    mockLiveModel(3000);
    const res = await send('讨厌你，烦死了');
    const reader = res.body!.getReader();
    await reader.read();
    await waitUntil(() => upstreamCalls > 0);
    await reader.cancel();

    const stop = await stopRoute(post('/api/chat/stop', { slug: SLUG }));
    expect(await stop.json()).toEqual({ success: true, stopped: true });
    expect(upstreamAborted).toBe(true);
    expect(getInflight(KEY)).toBeNull();

    const saved = await storageRepo.getConversation(SLUG, 0);
    expect(saved.map((m) => m.role)).toEqual(['user']);
    const after = await storageRepo.getPersona(SLUG);
    expect(after?.intimacy).toBe(before?.intimacy);
    expect(after?.emotionState).toEqual(before?.emotionState);

    mockLiveModel(0);
    const next = await send('好啦没事了');
    expect(next.status).toBe(200);
    await next.text();
    expect((await storageRepo.getConversation(SLUG, 0)).some((m) => m.role === 'assistant')).toBe(true);
  });

  it('群聊停止：中止正在说的人，后面的人也不再说，不用离线话术顶替', async () => {
    const group = await storageRepo.createGroup({ name: '停止测试群', memberSlugs: [SLUG, 'xia-you'] });
    mockLiveModel(3000);
    const res = await streamRoute(
      post('/api/chat/stream', { groupId: group.id, messages: [{ role: 'user', content: '大家在吗' }] })
    );
    const reader = res.body!.getReader();
    await reader.read();
    await waitUntil(() => upstreamCalls > 0);
    const stop = await stopRoute(post('/api/chat/stop', { groupId: group.id }));
    expect((await stop.json()).stopped).toBe(true);
    await reader.cancel();

    expect(upstreamCalls).toBe(1);
    const saved = (await storageRepo.getGroupConversation(group.id, 0)).filter((m) => !m.systemTip);
    expect(saved.map((m) => m.role)).toEqual(['user']);
  });

  it('没有正在生成的内容时停止不报错；缺少目标返回 400', async () => {
    expect((await (await stopRoute(post('/api/chat/stop', { slug: 'nobody' }))).json()).stopped).toBe(false);
    expect((await stopRoute(post('/api/chat/stop', {}))).status).toBe(400);
  });
});

describe('上一轮还在后台写时再发一条', () => {
  it('排队等它写完再发，并重新取上下文', async () => {
    const statuses = [409, 409, 200];
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: statuses.shift() })));
    const attempts: number[] = [];
    const res = await postChatStream((n) => void attempts.push(n), { retryMs: 1 });
    expect(res.status).toBe(200);
    expect(attempts).toEqual([0, 1, 2]);
  });

  it('等待途中点停止就不再发', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 409 })));
    const controller = new AbortController();
    const pending = postChatStream(() => ({}), { retryMs: 5000, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('补上刚写完的回复，刚发的话仍在最后', () => {
    const msg = (id: string, role: 'user' | 'assistant', content: string): ConversationMessage => ({
      id,
      role,
      content,
      timestamp: `2026-12-21T10:00:0${id}.000Z`,
    });
    const a = msg('1', 'user', '在吗');
    const reply = msg('2', 'assistant', '在');
    const b = msg('3', 'user', '吃了没');
    expect(historyAfterWaiting([a, b], [a, reply]).map((m) => m.content)).toEqual(['在吗', '在', '吃了没']);
    expect(historyAfterWaiting([a, b], null)).toEqual([a, b]);
  });
});
