import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as streamRoute } from '@/app/api/chat/stream/route';
import { EditNotAppliedError } from '@/lib/chat/edit-turn';
import { getInflight } from '@/lib/chat/inflight';
import { lastTurnCreatedBot, regenerableReplyId } from '@/lib/chat/last-turn';
import { TurnStoppedError } from '@/lib/chat/turn-stop';
import type { StreamEvent } from '@/lib/grok/stream-orchestrator';
import { executeGroupTurn, type GroupTurnRequest } from '@/lib/group/group-orchestrator';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

const NOON = new Date(2026, 11, 20, 12, 0);
const T0 = '2026-12-20T03:50:00.000Z';
const T1 = '2026-12-20T03:55:00.000Z';
const A = 'xia-you';
const B = 'lu-xi';
const user = (id: string, content: string, timestamp = T0): ConversationMessage => ({ id, role: 'user', content, timestamp });
const said = (id: string, extra: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id,
  role: 'assistant',
  content: `旧的${id}`,
  timestamp: T0,
  fromBot: { slug: A, name: '夏柚' },
  ...extra,
});

let upstream: 'ok' | 'down' | 'hang' = 'ok';
let failFirst = false;
let apiKey = 'sk-test';
let bodies: string[] = [];
let groupId = '';

const all = () => storageRepo.getGroupConversation(groupId, 0);
const ids = async () => (await all()).map((m) => m.id);
const seed = (list: ConversationMessage[]) => storageRepo.saveGroupConversation(groupId, list);

async function run(extra: Partial<GroupTurnRequest>, onEvent?: (e: StreamEvent) => void) {
  return executeGroupTurn({ groupId, now: NOON, reactionChance: 0, ...extra }, onEvent);
}
const again = (content = '晚上吃什么', extra: Partial<GroupTurnRequest> = {}, onEvent?: (e: StreamEvent) => void) =>
  run({ regenerate: true, userTurns: [{ content, timestamp: T0 }], ...extra }, onEvent);
const edit = (content = '晚上喝什么', extra: Partial<GroupTurnRequest> = {}) =>
  run({ editOf: { id: 'u1', at: T0 }, userTurns: [{ content, timestamp: T1 }], ...extra });

beforeEach(async () => {
  upstream = 'ok';
  failFirst = false;
  apiKey = 'sk-test';
  bodies = [];
  await storageRepo.listPersonas();
  groupId = (await storageRepo.createGroup({ name: '重来群', memberSlugs: [A, B] })).id;
  const settings = await storageRepo.getSettings();
  vi.spyOn(storageRepo, 'getSettings').mockImplementation(async () => ({
    ...settings,
    llmApiKey: apiKey,
    llmBaseUrl: apiKey ? 'http://127.0.0.1:9999/v1' : 'https://api.example.com/v1',
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = String(init?.body ?? '');
      bodies.push(body);
      if (upstream === 'down') throw new TypeError('fetch failed');
      // 第一个开口的人一直连不上，后面的人正常
      if (failFirst && JSON.parse(body).messages[0].content === JSON.parse(bodies[0]).messages[0].content) {
        return new Response('{}', { status: 401 });
      }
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

const turn = () => [
  user('u0', '早', '2026-12-20T01:00:00.000Z'),
  said('a0'),
  user('u1', '晚上吃什么'),
  said('a1'),
  said('a2', { fromBot: { slug: B, name: '鹿汐' } }),
  said('tip', { systemTip: true, fromBot: undefined }),
  said('amb', { ambient: 'idle' }),
];

describe('群聊重新生成', () => {
  it('换掉这一轮所有人的旧回复；你的话、更早的聊天和群友自己聊的都不动', async () => {
    await seed(turn());
    await again();
    const list = await all();
    expect(list.slice(0, 4).map((m) => m.id)).toEqual(['u0', 'a0', 'u1', 'amb']);
    expect(list.length).toBeGreaterThan(4);
    expect(list.slice(4).every((m) => m.role === 'assistant' && m.content.includes('酸梅汤'))).toBe(true);
    // 上下文里没有旧回复，最后一句是你的话
    const { messages } = JSON.parse(bodies[0]);
    expect(JSON.stringify(messages)).not.toContain('旧的a1');
    expect(JSON.stringify(messages.at(-1))).toContain('晚上吃什么');
  });

  it('模型连不上：旧回复都留着，不拿离线话术顶替，只提示一次', async () => {
    upstream = 'down';
    await seed(turn());
    const events: StreamEvent[] = [];
    expect(await again('晚上吃什么', {}, (e) => events.push(e))).toEqual([]);
    expect(await ids()).toEqual(turn().map((m) => m.id));
    const notices = events.filter((e) => e.type === 'degraded');
    expect(notices).toHaveLength(1);
    expect(JSON.stringify(notices)).toContain('原来的回复还在');
  });

  it('有人没连上、有人成功：用成功的换掉旧的，不夹离线话术', async () => {
    failFirst = true;
    const text = '@夏柚 @鹿汐 晚上吃什么';
    await seed([user('u1', text), said('a1')]);
    await again(text);
    const list = await all();
    expect(list.map((m) => m.id)).not.toContain('a1');
    expect(list.slice(1).length).toBeGreaterThan(0);
    expect(list.slice(1).every((m) => m.content.includes('酸梅汤'))).toBe(true);
  });

  it('没配模型：真回复不动；旧的本来就是离线演示时可以换', async () => {
    apiKey = '';
    await seed(turn());
    await expect(again()).rejects.toThrow('原来的回复还在');
    expect(await ids()).toEqual(turn().map((m) => m.id));

    await seed([user('u1', '晚上吃什么'), said('d1', { isDemoMode: true })]);
    await again();
    const after = await ids();
    expect(after).not.toContain('d1');
    expect(after.length).toBeGreaterThan(1);
  });

  it('第一句出来前点停止：什么都没变', async () => {
    upstream = 'hang';
    await seed(turn());
    const stop = new AbortController();
    const pending = again('晚上吃什么', { signal: stop.signal });
    const check = expect(pending).rejects.toBeInstanceOf(TurnStoppedError);
    await vi.waitFor(() => expect(bodies.length).toBeGreaterThan(0));
    stop.abort();
    await check;
    expect(await ids()).toEqual(turn().map((m) => m.id));
  });

  it('之后又聊过别的，或这一轮新建了角色：不重来', async () => {
    await seed([...turn(), user('u2', '算了', T1)]);
    await expect(again()).rejects.toMatchObject({ code: 'EDIT_STALE' });
    const created = said('c1', { botCreated: { slug: 'x', name: 'X' } as ConversationMessage['botCreated'] });
    await seed([user('u1', '晚上吃什么'), created]);
    await expect(again()).rejects.toMatchObject({ code: 'BOT_CREATED' });
    expect(bodies).toHaveLength(0);
  });

  it('断线重试、连发时带上已经存过的话：不会存两遍', async () => {
    await seed([user('u1', '晚上吃什么')]);
    await again();
    expect((await all()).filter((m) => m.role === 'user')).toHaveLength(1);

    await seed([user('u1', '晚上吃什么')]);
    await run({ userTurns: [{ content: '晚上吃什么', timestamp: T0 }, { content: '快说', timestamp: T1 }] });
    expect((await all()).filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['晚上吃什么', '快说']);
  });
});

describe('群聊改了重发', () => {
  it('新回复出来后换掉原话和旧回复；图片、引用、收藏跟着原话走', async () => {
    const list = turn();
    list[2] = { ...list[2], imageUrl: '/api/media/x.png', quote: { id: 'a0', name: '夏柚', text: '旧' }, favoritedAt: T0 };
    await seed(list);
    await edit();
    const after = await all();
    expect(after.slice(0, 3).map((m) => m.id)).toEqual(['u0', 'a0', 'amb']);
    expect(after[3]).toMatchObject({
      role: 'user',
      content: '晚上喝什么',
      timestamp: T1,
      imageUrl: '/api/media/x.png',
      quote: { id: 'a0' },
      favoritedAt: T0,
    });
    expect(after.slice(4).length).toBeGreaterThan(0);
    expect(after.filter((m) => m.role === 'user')).toHaveLength(2);
    expect(bodies[0]).not.toContain('晚上吃什么');
  });

  it('连发几条时只改最后一条', async () => {
    await seed([user('u-1', '在吗', '2026-12-20T03:49:00.000Z'), user('u1', '晚上吃什么'), said('a1')]);
    await edit();
    expect((await all()).filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['在吗', '晚上喝什么']);
    expect(bodies[0]).toContain('在吗');
  });

  it('模型连不上：原话、旧回复和角色心情都不变', async () => {
    upstream = 'down';
    await seed(turn());
    const write = vi.spyOn(storageRepo, 'updateEmotionAndIntimacy');
    const failed = await edit('@夏柚 滚，你真恶心，别烦我').catch((e) => e);
    expect(failed).toBeInstanceOf(EditNotAppliedError);
    expect(failed.message).toContain('没有改动');
    expect(await ids()).toEqual(turn().map((m) => m.id));
    expect(write).not.toHaveBeenCalled();
  });

  it('接口：群里也能改，开场时不行', async () => {
    await seed(turn());
    const post = (extra: object) =>
      streamRoute(
        new Request('http://localhost/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            groupId,
            messages: [{ role: 'user', content: '晚上喝什么', timestamp: T1 }],
            editOf: { id: 'u1', at: T0 },
            ...extra,
          }),
        })
      );
    expect((await post({ kickoff: true })).status).toBe(400);
    const res = await post({});
    await res.body!.cancel();
    await vi.waitFor(() => expect(getInflight(`group:${groupId}`)).toBeFalsy(), { timeout: 8000 });
    const contents = (await all()).map((m) => m.content);
    expect(contents).toContain('晚上喝什么');
    expect(contents).not.toContain('晚上吃什么');
  });
});

describe('哪条能重新生成', () => {
  it('群里跳过灰色提示和群友闲聊；新建角色的那轮认得出来', () => {
    expect(regenerableReplyId(turn())).toBe('a2');
    expect(regenerableReplyId([user('u1', '嗯'), said('amb', { ambient: 'idle' })])).toBeNull();
    expect(lastTurnCreatedBot(turn())).toBe(false);
  });
});
