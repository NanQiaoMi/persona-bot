import { beforeEach, describe, expect, it } from 'vitest';
import { GET, POST } from '@/app/api/favorites/route';
import type { FavoriteItem } from '@/lib/chat/favorites';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

const SLUG = 'chen-ye';
const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
const chat = (n: number, tag: string): ConversationMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${tag}-${i}`,
    role: i % 2 ? ('assistant' as const) : ('user' as const),
    content: `${tag}${i}`,
    timestamp: at(i),
  }));

const mark = (body: object) =>
  POST(new Request('http://localhost/api/favorites', { method: 'POST', body: JSON.stringify(body) }));
const list = async (): Promise<FavoriteItem[]> => (await (await GET()).json()).items;

beforeEach(async () => {
  await storageRepo.listPersonas();
  await storageRepo.saveConversation(SLUG, []);
  for (const g of await storageRepo.listGroups()) await storageRepo.deleteGroup(g.id);
});

describe('收藏', () => {
  it('单聊、群聊、归档的旧消息都能收藏，集中列出，最近收藏的在前', async () => {
    await storageRepo.clearConversation(SLUG);
    await storageRepo.appendMessages(SLUG, chat(230, '聊'));
    const group = await storageRepo.createGroup({ name: '周末群', memberSlugs: [SLUG, 'lu-xi'] });
    await storageRepo.appendGroupMessages(group.id, chat(3, '群'));

    // 聊-1 已经归档
    expect((await storageRepo.getConversation(SLUG, 0)).some((m) => m.id === '聊-1')).toBe(false);
    for (const body of [
      { slug: SLUG, id: '聊-1' },
      { slug: SLUG, id: '聊-229' },
      { groupId: group.id, id: '群-0' },
    ]) {
      expect((await mark({ ...body, on: true })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 3));
    }
    const items = await list();
    expect(items.map((i) => i.id)).toEqual(['群-0', '聊-229', '聊-1']);
    expect(items[0]).toMatchObject({ chatTitle: '周末群', speaker: '我', target: { groupId: group.id } });
    // 收藏归档消息不改动顺序、不多出一条
    const full = await storageRepo.getFullConversation(SLUG);
    expect(full.map((m) => m.id)).toEqual(chat(230, '聊').map((m) => m.id));

    await mark({ slug: SLUG, id: '聊-1', on: false });
    expect((await list()).map((i) => i.id)).toEqual(['群-0', '聊-229']);
    expect((await storageRepo.findConversationMessage(SLUG, '聊-1'))).not.toHaveProperty('favoritedAt');
  });

  it('清空聊天后收藏一起收起，恢复后还在', async () => {
    await storageRepo.appendMessages(SLUG, chat(4, '清'));
    await mark({ slug: SLUG, id: '清-3', on: true });
    const clearedId = await storageRepo.clearConversation(SLUG);
    expect(await list()).toEqual([]);
    await storageRepo.restoreConversation(SLUG, clearedId!);
    expect((await list()).map((i) => i.id)).toEqual(['清-3']);
  });

  it('刚发出的那句 id 对不上时按时间认，但只认你自己说的', async () => {
    await storageRepo.appendMessages(SLUG, chat(4, '时'));
    expect(await (await mark({ slug: SLUG, id: 'local', at: at(2), on: true })).json()).toMatchObject({ id: '时-2' });
    expect((await mark({ slug: SLUG, id: 'local', at: at(3), on: true })).status).toBe(404);
  });

  it('参数不对、聊天不存在时给出明确结果', async () => {
    expect((await mark({ slug: SLUG, on: true })).status).toBe(400);
    expect((await mark({ slug: SLUG, groupId: 'g', id: 'x', on: true })).status).toBe(400);
    expect((await mark({ slug: SLUG, id: 'x', on: 'yes' })).status).toBe(400);
    expect((await mark({ slug: 'nobody', id: 'x', on: true })).status).toBe(404);
  });
});
