import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getHistory } from '@/app/api/history/route';
import { GET as exportHistory } from '@/app/api/history/export/route';
import { GET as searchRoute } from '@/app/api/history/search/route';
import { GET as listCleared, POST as restoreCleared } from '@/app/api/history/cleared/route';
import { POST as clearRoute } from '@/app/api/conversations/route';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

const SLUG = 'chen-ye';
const START = Date.parse('2026-01-01T00:00:00.000Z');
const msg = (i: number): ConversationMessage => ({
  id: `h${i}`,
  role: i % 2 ? 'assistant' : 'user',
  content: i === 10 ? '我们约在外滩见面' : `第${i}条，随便聊聊今天发生的事情`,
  timestamp: new Date(START + i * 60_000).toISOString(),
});
const call = (handler: (r: Request) => Promise<Response>, path: string, params: Record<string, string>) =>
  handler(new Request(`http://localhost${path}?${new URLSearchParams(params)}`));

describe('聊天记录接口（5000 条）', { timeout: 30_000 }, () => {
  beforeEach(async () => {
    await storageRepo.listPersonas();
    await storageRepo.saveConversation(SLUG, []);
    await storageRepo.appendMessages(SLUG, Array.from({ length: 5000 }, (_, i) => msg(i)));
  });

  it('翻页跨过归档与最近记录的交界，搜索 1 秒内出结果，导出完整', async () => {
    const page = await (await call(getHistory, '/api/history', { slug: SLUG, before: 'h4900' })).json();
    expect(page.messages.map((m: ConversationMessage) => m.id)).toEqual(
      Array.from({ length: 50 }, (_, i) => `h${4850 + i}`)
    );
    const cross = await (await call(getHistory, '/api/history', { slug: SLUG, around: 'h4800', limit: '20' })).json();
    expect(cross.messages).toHaveLength(41);

    const t0 = performance.now();
    const found = await (await call(searchRoute, '/api/history/search', { slug: SLUG, q: '外滩' })).json();
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(found).toMatchObject({ total: 1, hits: [{ id: 'h10' }] });

    const res = await call(exportHistory, '/api/history/export', { slug: SLUG, format: 'json' });
    expect(res.headers.get('content-disposition')).toContain("filename*=UTF-8''");
    expect((await res.json()).messages).toHaveLength(5000);
  });

  it('群聊同样能翻看、搜索，并显示是谁说的', async () => {
    const group = await storageRepo.createGroup({ name: '周末局', memberSlugs: [SLUG, 'lu-xi'] });
    await storageRepo.appendGroupMessages(
      group.id,
      Array.from({ length: 400 }, (_, i) => ({ ...msg(i), ...(i % 2 ? { fromBot: { slug: 'lu-xi', name: '鹿汐' } } : {}) }))
    );
    const page = await (await call(getHistory, '/api/history', { groupId: group.id, before: 'h110' })).json();
    expect(page.messages.at(-1).id).toBe('h109');
    const found = await (await call(searchRoute, '/api/history/search', { groupId: group.id, q: '第11条' })).json();
    expect(found.hits[0]).toMatchObject({ id: 'h11', speaker: '鹿汐' });
  });

  it('清空后能列出并恢复；编号不对时 404', async () => {
    const clearedRes = await clearRoute(
      new Request('http://localhost/api/conversations', {
        method: 'POST',
        body: JSON.stringify({ slug: SLUG, messages: [] }),
      })
    );
    const { clearedId } = await clearedRes.json();
    const listed = await (await call(listCleared, '/api/history/cleared', { slug: SLUG })).json();
    expect(listed.items[0]).toMatchObject({ id: clearedId, count: 5000 });
    const post = (body: unknown) =>
      restoreCleared(new Request('http://localhost/api/history/cleared', { method: 'POST', body: JSON.stringify(body) }));
    expect((await post({ slug: SLUG, id: '1234567890123' })).status).toBe(404);
    expect((await post({ slug: SLUG })).status).toBe(400);
    expect((await post({ slug: SLUG, id: clearedId })).status).toBe(200);
    expect(await storageRepo.getFullConversation(SLUG)).toHaveLength(5000);
  });

  it('参数不对时给出明确状态，不会 500', async () => {
    expect((await call(getHistory, '/api/history', { slug: SLUG })).status).toBe(400);
    expect((await call(getHistory, '/api/history', { slug: SLUG, before: 'nope' })).status).toBe(404);
    expect((await call(searchRoute, '/api/history/search', { slug: '../../etc', q: 'a' })).status).toBe(404);
    expect((await call(exportHistory, '/api/history/export', { groupId: 'none' })).status).toBe(404);
    expect((await call(exportHistory, '/api/history/export', { slug: SLUG, tz: 'Bad/Zone' })).status).toBe(200);
  });
});
