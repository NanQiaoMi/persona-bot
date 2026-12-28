import fs from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/media/cleanup/route';
import { GENERATED_MEDIA_DIR } from '@/lib/grok/image-generator';
import {
  MIN_ORPHAN_AGE_MS,
  TRASH_RETENTION_MS,
  getMediaUsage,
  restoreMedia,
  sweepMediaTrash,
  trashMedia,
} from '@/lib/media/media-cleanup';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';
import type { PersonaRecord } from '@/lib/storage/types';

const root = resolveDataRoot();
const trashDir = path.join(root, '.data', 'media-trash');
const url = (name: string) => `/api/media/${name}`;
const exists = (p: string) => fs.access(p).then(() => true, () => false);
const candidateNames = async () => (await getMediaUsage()).candidates.map((f) => f.name);

async function addImage(name: string, ageMs = 3 * MIN_ORPHAN_AGE_MS) {
  await fs.mkdir(GENERATED_MEDIA_DIR, { recursive: true });
  const file = path.join(GENERATED_MEDIA_DIR, name);
  await fs.writeFile(file, `image:${name}`);
  const time = new Date(Date.now() - ageMs);
  await fs.utimes(file, time, time);
}

// 内置角色每个进程只初始化一次：先留一份，清空目录后再写回
let luXi: PersonaRecord;

beforeEach(async () => {
  luXi ??= (await storageRepo.getPersona('lu-xi'))!;
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(path.join(root, '.data'), { recursive: true });
  await fs.mkdir(path.join(root, 'exes'), { recursive: true });
  await storageRepo.savePersona(structuredClone(luXi));
});

const message = (imageUrl: string) => ({
  id: 'm1',
  role: 'assistant' as const,
  content: '看',
  timestamp: new Date().toISOString(),
  mediaCards: [{ type: 'photo' as const, caption: '照片', imageUrl }],
});

describe('还在用的图不会被列为可清理', () => {
  const setProfile = (patch: object) =>
    storageRepo.updatePersona('lu-xi', (p) => ({ ...p, profile: { ...p.profile, ...patch } }));

  const sources: Array<[string, (u: string) => Promise<unknown>]> = [
    ['单聊里 TA 发的照片', (u) => storageRepo.saveConversation('lu-xi', [message(u)])],
    ['单聊里你发的图', (u) => storageRepo.saveConversation('lu-xi', [{ ...message(''), role: 'user', mediaCards: undefined, imageUrl: u }])],
    ['群聊', async (u) => {
      const group = await storageRepo.createGroup({ name: '群', memberSlugs: ['lu-xi', 'chen-ye'] });
      await storageRepo.saveGroupConversation(group.id, [message(u)]);
    }],
    ['朋友圈', (u) => storageRepo.saveMoments('lu-xi', [{ id: 'p1', content: '今天', images: [{ url: u }], createdAt: new Date().toISOString() } as never])],
    ['头像', (u) => setProfile({ avatarImage: u })],
    ['人物参考图', (u) => setProfile({ referenceImageUrl: u })],
    ['朋友圈封面', (u) => setProfile({ momentsCoverUrl: u })],
    ['场景资产', (u) => storageRepo.saveSceneAssets('lu-xi', [{ id: 'a1', name: '书房', imageUrl: u } as never])],
    ['世界设定', (u) => storageRepo.updateWorld('lu-xi', (w) => ({ ...w, entries: [{ id: 'w1', name: '猫', kind: 'pet', imageUrl: u } as never] }))],
    ['只剩快照里还有', async (u) => {
      await setProfile({ referenceImageUrl: u });
      await storageRepo.createSnapshot('lu-xi', '测试');
      await setProfile({ referenceImageUrl: undefined });
      expect((await storageRepo.getPersona('lu-xi'))!.profile.referenceImageUrl).toBeFalsy();
    }],
    ['文字里紧跟在换行后的文件名', (u) => storageRepo.saveConversation('lu-xi', [{ ...message(''), content: `看\n${path.basename(u)}` }])],
  ];

  it.each(sources)('%s', async (_label, use) => {
    await addImage('photo_1_used.png');
    await addImage('photo_2_orphan.png');
    await use(url('photo_1_used.png'));
    expect(await candidateNames()).toEqual(['photo_2_orphan.png']);
    expect(await trashMedia(['photo_1_used.png'])).toEqual([]);
    expect(await exists(path.join(GENERATED_MEDIA_DIR, 'photo_1_used.png'))).toBe(true);
  });

  it('刚生成不到一天的图不列入', async () => {
    await addImage('photo_1_new.png', 1000);
    expect(await candidateNames()).toEqual([]);
  });

  it('数据目录缺失或有文件读不了时停手，不当成没有引用', async () => {
    await addImage('photo_1_x.png');
    const locked = path.join(root, 'exes', 'lu-xi', 'conversations.json');
    await fs.writeFile(locked, '[]');
    // 不用 chmod：Windows 和 root 都不受它限制
    const readFile = fs.readFile;
    const spy = vi.spyOn(fs, 'readFile').mockImplementation(((file: string, ...rest: never[]) =>
      file === locked
        ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
        : readFile(file, ...rest)) as typeof fs.readFile);
    await expect(trashMedia(['photo_1_x.png'])).rejects.toThrow('denied');
    spy.mockRestore();
    await fs.rm(path.join(root, 'exes'), { recursive: true });
    await expect(trashMedia(['photo_1_x.png'])).rejects.toThrow();
    expect(await exists(path.join(GENERATED_MEDIA_DIR, 'photo_1_x.png'))).toBe(true);
  });
});

describe('回收目录', () => {
  it('移入后可以原样恢复', async () => {
    await addImage('photo_1_a.png');
    expect(await trashMedia(['photo_1_a.png', '../../settings.json'])).toEqual(['photo_1_a.png']);
    expect(await exists(path.join(GENERATED_MEDIA_DIR, 'photo_1_a.png'))).toBe(false);
    expect((await getMediaUsage()).trash.map((t) => t.name)).toEqual(['photo_1_a.png']);
    expect(await restoreMedia(['photo_1_a.png'])).toEqual(['photo_1_a.png']);
    expect(await fs.readFile(path.join(GENERATED_MEDIA_DIR, 'photo_1_a.png'), 'utf-8')).toBe('image:photo_1_a.png');
    expect(await fs.readdir(trashDir)).toEqual([]);
  });

  it('恢复时不覆盖已有的同名文件', async () => {
    await addImage('photo_1_a.png');
    await trashMedia(['photo_1_a.png']);
    await fs.writeFile(path.join(GENERATED_MEDIA_DIR, 'photo_1_a.png'), '新的');
    expect(await restoreMedia(['photo_1_a.png'])).toEqual([]);
    expect(await fs.readFile(path.join(GENERATED_MEDIA_DIR, 'photo_1_a.png'), 'utf-8')).toBe('新的');
    expect(await fs.readdir(trashDir)).toHaveLength(1);
  });

  it('不满 7 天不删，满 7 天才彻底删除', async () => {
    const now = Date.now();
    await addImage('photo_1_a.png');
    await trashMedia(['photo_1_a.png'], now);
    expect(await sweepMediaTrash(now + TRASH_RETENTION_MS - 1)).toEqual({ restored: [], deleted: [] });
    expect(await sweepMediaTrash(now + TRASH_RETENTION_MS)).toEqual({ restored: [], deleted: ['photo_1_a.png'] });
    expect(await fs.readdir(trashDir)).toEqual([]);
  });

  it('回收期间又被用到：自动放回，到期也不删', async () => {
    const now = Date.now();
    await addImage('photo_1_a.png');
    await trashMedia(['photo_1_a.png'], now);
    await storageRepo.saveConversation('lu-xi', [message(url('photo_1_a.png'))]);
    expect(await sweepMediaTrash(now + 2 * TRASH_RETENTION_MS)).toEqual({ restored: ['photo_1_a.png'], deleted: [] });
    expect(await exists(path.join(GENERATED_MEDIA_DIR, 'photo_1_a.png'))).toBe(true);
  });

  it('不认识的文件一律不碰', async () => {
    await fs.mkdir(trashDir, { recursive: true });
    await fs.writeFile(path.join(trashDir, 'notes.txt'), 'x');
    await sweepMediaTrash(Date.now() + 10 * TRASH_RETENTION_MS);
    expect(await fs.readdir(trashDir)).toEqual(['notes.txt']);
  });
});

describe('接口', () => {
  const post = (body: unknown) =>
    POST(new Request('http://localhost/api/media/cleanup', { method: 'POST', body: JSON.stringify(body) }));

  it('查看不改动文件；清理与恢复返回最新占用；参数不对返回 400', async () => {
    await addImage('photo_1_a.png');
    expect((await (await GET()).json()).usage.candidates).toHaveLength(1);
    expect(await exists(path.join(GENERATED_MEDIA_DIR, 'photo_1_a.png'))).toBe(true);
    const trashed = await (await post({ action: 'trash', names: ['photo_1_a.png'] })).json();
    expect(trashed).toMatchObject({ success: true, done: ['photo_1_a.png'], usage: { total: { count: 0 } } });
    expect((await (await post({ action: 'restore', names: ['photo_1_a.png'] })).json()).done).toEqual(['photo_1_a.png']);
    expect((await post({ action: 'trash' })).status).toBe(400);
    expect((await post({ action: 'purge', names: [] })).status).toBe(400);
  });
});
