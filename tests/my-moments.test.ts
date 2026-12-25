import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/my-moments/route';
import { executeGroupTurn } from '@/lib/group/group-orchestrator';
import { executeGrokChatTurn } from '@/lib/grok/stream-orchestrator';
import { tidyComment } from '@/lib/persona/moment-comment';
import { addUserMomentCommentAndReply, ensureInitialMoments } from '@/lib/persona/moments';
import { deleteMyMoment, MAX_COMMENTERS, planReactions, publishMyMoment, replyInMyMoment, runDueReactions } from '@/lib/persona/my-moments';
import { getPresenceState } from '@/lib/persona/daily-rhythm';
import { storageRepo } from '@/lib/storage/repository';
import type { PersonaRecord } from '@/lib/storage/types';
import { DEFAULT_BACKGROUND_LIMITS } from '@/lib/usage/types';

const LATER = () => new Date(Date.now() + 3 * 86400_000);
const eager = () => 0; // 都想评论，都尽快
let bodies: Array<{ stream?: boolean; messages: Array<{ content: string }> }>;
let write: () => Promise<string>;
const comments = () => bodies.filter((b) => !b.stream && String(b.messages[0].content).includes('评论区说话'));
const systemPrompts = () => bodies.filter((b) => b.stream).map((b) => b.messages[0].content);
const say = (slug: string) =>
  executeGrokChatTurn({ slug, messages: [{ role: 'user', content: '在吗', timestamp: new Date().toISOString() }], thinkMode: false, deepSearch: false });
const post = async (body: object) => {
  const res = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};

beforeEach(async () => {
  await storageRepo.listPersonas();
  await storageRepo.updateMyMoments(() => []);
  await storageRepo.saveSettings({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9/v1', backgroundLimits: DEFAULT_BACKGROUND_LIMITS });
  bodies = [];
  write = async () => '这也太好看了';
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    if (body.stream) {
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: '在呀' } }] })}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    return Response.json({ choices: [{ message: { content: await write() } }] });
  });
});
afterEach(() => vi.restoreAllMocks());

describe('谁来互动、什么时候', () => {
  const all = async () =>
    (await Promise.all((await storageRepo.listPersonas()).filter((p) => !p.isMaster).map((p) => storageRepo.getPersona(p.slug)))) as PersonaRecord[];

  it('最多 3 个人评论，其余改为点赞；时间错开且避开睡觉；闹别扭的不理', async () => {
    const people = await all();
    const many = [...people, ...people.map((p) => ({ ...p, slug: `${p.slug}-b` }))].map((p) => ({ ...p, emotionState: { ...p.emotionState, sulking: undefined } }));
    const now = new Date(2026, 11, 25, 23, 50);
    const plan = planReactions(many, now, eager);
    expect(plan.filter((r) => r.kind === 'comment')).toHaveLength(MAX_COMMENTERS);
    expect(plan).toHaveLength(many.length);
    let n = 0;
    const spread = planReactions(many, now, () => ((n += 1) * 0.13) % 0.5);
    expect(new Set(spread.map((r) => r.at)).size).toBeGreaterThan(1);
    for (const r of [...plan, ...spread]) {
      expect(Date.parse(r.at)).toBeGreaterThan(now.getTime());
      expect(getPresenceState(many.find((p) => p.slug === r.slug)!, new Date(r.at)).availability).not.toBe('asleep');
    }
    expect(planReactions(many, now, () => 0.999)).toEqual([]);
    const sulky = { ...people[0], emotionState: { ...people[0].emotionState, sulking: { level: 2, reason: '' } } } as PersonaRecord;
    expect(planReactions([sulky], now, eager)).toEqual([]);
  });

  it('没到点不出现；到点后评论；同时来问只做一遍；页面看不到还没到点的安排', async () => {
    await publishMyMoment({ content: '今天爬山了', visibleTo: ['xia-you'] }, { random: eager });
    expect(await runDueReactions(new Date())).toEqual([]);
    const [a, b] = await Promise.all([runDueReactions(LATER()), runDueReactions(LATER())]);
    expect([...a, ...b]).toEqual([{ name: '夏柚', kind: 'comment' }]);
    const { posts } = await (await GET()).json();
    expect(posts[0].comments).toHaveLength(1);
    expect(posts[0].comments[0]).toMatchObject({ authorSlug: 'xia-you', content: '这也太好看了' });
    expect(posts[0]).not.toHaveProperty('pending');
    expect(comments()).toHaveLength(1);
  });

  it('模型出错、说跳过、被关掉或没配置时：只点赞，不说套话', async () => {
    const outcome = async () => {
      await storageRepo.updateMyMoments(() => []);
      await publishMyMoment({ content: '随便发发', visibleTo: ['xia-you'] }, { random: eager });
      await runDueReactions(LATER());
      const [p] = await storageRepo.getMyMoments();
      return [p.likes.length, p.comments.length];
    };
    write = async () => { throw new Error('down'); };
    expect(await outcome()).toEqual([1, 0]);
    write = async () => '「跳过」';
    expect(await outcome()).toEqual([1, 0]);
    await storageRepo.saveSettings({ backgroundLimits: { ...DEFAULT_BACKGROUND_LIMITS, moments: { enabled: false, dailyMax: 0 } } });
    const before = comments().length;
    expect(await outcome()).toEqual([1, 0]);
    expect(comments()).toHaveLength(before);
  });

  it('等评论的时候你删了这条：不会又冒出来', async () => {
    // 两个人都是来评论的；要是有只点赞的人，作息排在前面时会先点上赞
    const p = await publishMyMoment({ content: '发错了', visibleTo: ['xia-you', 'lu-xi'] }, { random: eager });
    write = async () => { await deleteMyMoment(p.id); return '哈哈'; };
    expect(await runDueReactions(LATER())).toEqual([]);
    expect(await storageRepo.getMyMoments()).toEqual([]);
  });
});

describe('聊天里接得上，看不到的不会知道', { timeout: 30_000 }, () => {
  it('看得到的单聊里知道；看不到的、群里、删除后都没有', async () => {
    const p = await publishMyMoment({ content: '偷偷去了敦煌', visibleTo: ['xia-you'] }, { random: eager });
    await runDueReactions(LATER());
    const replied = await replyInMyMoment(p.id, 'xia-you', '给你带了石头');
    expect(replied?.replied).toBe(true);
    expect(comments().at(-1)!.messages[1].content).toContain('给你带了石头');

    bodies = [];
    await say('xia-you');
    expect(systemPrompts()[0]).toContain('偷偷去了敦煌');
    expect(systemPrompts()[0]).toContain('给你带了石头');
    bodies = [];
    await say('lu-xi');
    const group = await storageRepo.createGroup({ name: '群', memberSlugs: ['xia-you', 'lu-xi'] });
    await executeGroupTurn({ groupId: group.id, userTurns: [{ content: '@夏柚 在吗' }], now: new Date(2026, 11, 23, 20), reactionChance: 0 });
    expect(systemPrompts().length).toBeGreaterThan(1);
    expect(JSON.stringify(bodies)).not.toMatch(/敦煌|带了石头/);

    await deleteMyMoment(p.id);
    bodies = [];
    await say('xia-you');
    expect(JSON.stringify(bodies)).not.toContain('偷偷去了敦煌');
  });

  it('你在 TA 动态下说过的话和 TA 的回复，单聊里接得上', async () => {
    const persona = (await storageRepo.getPersona('lu-xi'))!;
    const [target] = await ensureInitialMoments(persona);
    write = async () => '下次带你去拍';
    await addUserMomentCommentAndReply('lu-xi', target.id, '这张在哪拍的');
    bodies = [];
    await say('lu-xi');
    expect(systemPrompts()[0]).toContain('对方：这张在哪拍的');
    expect(systemPrompts()[0]).toContain('你：下次带你去拍');
  });

  it('看不到的人、没评论过的人都不能被回复', async () => {
    const p = await publishMyMoment({ content: 'x', visibleTo: ['xia-you'] }, { random: () => 0.999 });
    expect(await replyInMyMoment(p.id, 'lu-xi', '嗨')).toBeNull();
    expect(await replyInMyMoment(p.id, 'xia-you', '嗨')).toBeNull();
    expect((await storageRepo.getMyMoments())[0].comments).toEqual([]);
  });
});

describe('接口', () => {
  it('可见范围不明确、内容为空、照片地址不对时不发', async () => {
    expect((await post({ action: 'publish', content: 'x' })).status).toBe(400);
    expect((await post({ action: 'publish', content: ' ', visibleTo: 'all' })).status).toBe(400);
    expect((await post({ action: 'publish', content: '', imageUrl: 'http://evil/x.png', visibleTo: 'all' })).status).toBe(400);
    expect((await post({ action: 'publish', content: '长'.repeat(501), visibleTo: 'all' })).status).toBe(400);
    expect(await storageRepo.getMyMoments()).toEqual([]);
    const ok = await post({ action: 'publish', content: '只有自己', visibleTo: ['nobody', 'master-bot'] });
    expect(ok.body.post.visibleTo).toEqual([]);
  });
});

it('tidyComment：去掉前缀、引号和思考过程', () => {
  expect(tidyComment('<think>嗯</think>\n夏柚：“好看！”', '夏柚')).toBe('好看！');
  expect(tidyComment('「好看！」\n第二行', '夏柚')).toBe('好看！');
  expect(tidyComment('跳过。', '夏柚')).toBe('');
});
