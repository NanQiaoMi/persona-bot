import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { GET as downloadBackup } from '@/app/api/backup/route';
import { POST as upload } from '@/app/api/media/photo/route';
import { buildStreamRequestBody } from '@/lib/chat/switch-sync';
import { MIN_ORPHAN_AGE_MS, TRASH_RETENTION_MS, sweepMediaTrash, trashMedia } from '@/lib/media/media-cleanup';
import { GENERATED_MEDIA_DIR } from '@/lib/media/media-dir';
import { externalizePhotos, isUserPhotoFile, saveUserPhoto } from '@/lib/media/user-photo';
import { fs as nodeFs } from '@/lib/node-io';
import { appendToArchive } from '@/lib/storage/history-archive';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';
import { fitPhoto } from '@/lib/ui/photo';

const jpg = (seed: number, size = 2000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, seed)]);
const embed = (data: Buffer, type = 'jpeg') => `data:image/${type};base64,${data.toString('base64')}`;
const msg = (id: string, imageUrl?: string): ConversationMessage => ({
  id, role: 'user', content: `说-${id}`, timestamp: '2026-01-01T00:00:00.000Z', ...(imageUrl ? { imageUrl } : {}),
});
const exe = (...p: string[]) => path.join(resolveDataRoot(), 'exes', 'lu-xi', ...p);
const nameOf = (url?: string) => url!.replace('/api/media/', '');
const photoOf = (url?: string) => fs.readFile(path.join(GENERATED_MEDIA_DIR, nameOf(url)));
const post = (body: Buffer) => upload(new Request('http://127.0.0.1/api/media/photo', { method: 'POST', body: new Uint8Array(body) }));

beforeEach(async () => {
  await storageRepo.listPersonas();
  await fs.rm(GENERATED_MEDIA_DIR, { recursive: true, force: true });
  for (const n of await fs.readdir(exe())) {
    if (n.startsWith('history') || n.startsWith('conversations.json')) await fs.rm(exe(n), { recursive: true });
  }
});
afterEach(() => vi.restoreAllMocks());

describe('存照片', () => {
  it('同一张只存一份，内容一字不差；认文件头，不认声明', async () => {
    const first = await (await post(jpg(1))).json();
    expect(first.success).toBe(true);
    expect((await (await post(jpg(1))).json()).imageUrl).toBe(first.imageUrl);
    expect(isUserPhotoFile(nameOf(first.imageUrl))).toBe(true);
    expect(await photoOf(first.imageUrl)).toEqual(jpg(1));
    expect(await fs.readdir(GENERATED_MEDIA_DIR)).toHaveLength(1);
    expect((await post(Buffer.from('<svg onload="alert(1)"></svg>'))).status).toBe(400);
    expect((await post(jpg(1, 9 * 1024 * 1024))).status).toBe(413);
  });

  it('缩小：普通照片长边 1600，小图不放大，长截图仍看得清字', () => {
    expect(fitPhoto(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitPhoto(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitPhoto(1080, 6000)).toEqual({ width: 720, height: 4000 });
    expect(Math.max(...Object.values(fitPhoto(1000, 60000)))).toBe(8000);
  });

  it('连发 10 张之后，请求仍然很小；没转存的旧图不重传', async () => {
    const messages = await Promise.all([...Array(10).keys()].map(async (i) => msg(`p${i}`, (await saveUserPhoto(jpg(i)))!)));
    messages.push(msg('old', embed(jpg(99, 3 * 1024 * 1024))), msg('text'));
    const body = buildStreamRequestBody({ slug: 'lu-xi', groupId: null, mode: 'authentic', thinkMode: false, deepSearch: false, messages });
    expect(JSON.stringify(body).length).toBeLessThan(10_000);
    expect(body.messages[0].imageUrl).toBe(messages[0].imageUrl);
    expect(body.messages[10].imageUrl).toBeUndefined();
  });
});

describe('旧聊天里整张嵌入的照片', () => {
  it('主文件、归档、回收区和群聊都转存；条数、文字、坏行和图片内容都不变', async () => {
    const group = await storageRepo.createGroup({ name: '群', memberSlugs: ['lu-xi', 'chen-ye'] });
    const groupFile = path.join(resolveDataRoot(), '.data', 'groups', group.id, 'conversations.json');
    await fs.writeFile(groupFile, JSON.stringify([msg('g', embed(jpg(5)))]));
    await fs.writeFile(exe('conversations.json'), JSON.stringify([msg('a', embed(jpg(1))), msg('b')]));
    const line = (m: ConversationMessage) => JSON.stringify(m);
    const broken = '{"id":"坏行","imageUrl":"data:image/jpeg;base64,AAAA';
    await fs.mkdir(exe('history'));
    await fs.writeFile(exe('history', 'seg-000001.jsonl'), [line(msg('c', embed(jpg(2)))), broken, line(msg('d')), ''].join('\n'));
    const cleared = `history-cleared-${Date.now()}`;
    await fs.mkdir(exe(cleared, 'history-replaced-1'), { recursive: true });
    await fs.writeFile(exe(cleared, 'history-replaced-1', 'seg-000001.jsonl'), `${line(msg('e', embed(jpg(3))))}\n`);

    expect(await storageRepo.externalizeStoredPhotos()).toBe(4);
    expect(await storageRepo.externalizeStoredPhotos()).toBe(0);

    const full = await storageRepo.getFullConversation('lu-xi');
    expect(full.map((m) => m.content)).toEqual(['说-c', '说-d', '说-a', '说-b']);
    expect(await photoOf(full[0].imageUrl)).toEqual(jpg(2));
    expect(await photoOf(full[2].imageUrl)).toEqual(jpg(1));
    expect((await fs.readFile(exe('history', 'seg-000001.jsonl'), 'utf-8')).split('\n')[1]).toBe(broken);
    expect(JSON.parse(await fs.readFile(exe(cleared, 'history-replaced-1', 'seg-000001.jsonl'), 'utf-8')).imageUrl).toMatch(/^\/api\/media\/user_/);
    expect(JSON.parse(await fs.readFile(groupFile, 'utf-8'))[0].imageUrl).toMatch(/^\/api\/media\/user_/);
  });

  it('转存到一半失败：聊天文件没动过，下次接着做完', async () => {
    const before = JSON.stringify([msg('a', embed(jpg(1))), msg('b', embed(jpg(2)))]);
    await fs.writeFile(exe('conversations.json'), before);
    const rename = nodeFs.rename.bind(nodeFs);
    vi.spyOn(nodeFs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('conversations.json')) throw new Error('断电');
      return rename(from, to);
    });
    await expect(storageRepo.externalizeStoredPhotos()).rejects.toThrow('断电');
    expect(await fs.readFile(exe('conversations.json'), 'utf-8')).toBe(before);
    vi.restoreAllMocks();
    expect(await storageRepo.externalizeStoredPhotos()).toBe(1);
    expect((await fs.readdir(GENERATED_MEDIA_DIR)).filter(isUserPhotoFile)).toHaveLength(2);
  });

  it('存不了的格式、磁盘写不进去时保持原样；没有可换的返回同一个数组', async () => {
    const gif = [msg('g', embed(Buffer.from('GIF89a-------------'), 'gif'))];
    expect(await externalizePhotos(gif)).toBe(gif);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(nodeFs, 'open').mockRejectedValue(new Error('ENOSPC'));
    const list = [msg('a', embed(jpg(7)))];
    expect(await externalizePhotos(list)).toBe(list);
  });

  it('还没转存时读出来、新写进去的也都是地址', async () => {
    await fs.writeFile(exe('conversations.json'), JSON.stringify([msg('a', embed(jpg(1)))]));
    await appendToArchive(exe(), [msg('z', embed(jpg(4)))]);
    expect((await storageRepo.getConversation('lu-xi'))[0].imageUrl).toMatch(/^\/api\//);
    expect((await storageRepo.getFullConversation('lu-xi'))[0].imageUrl).toMatch(/^\/api\//);
    await storageRepo.appendMessages('lu-xi', [msg('b', embed(jpg(2)))]);
    expect(await fs.readFile(exe('conversations.json'), 'utf-8')).not.toContain('data:image');
  });
});

describe('照片不会丢', () => {
  it('不含图片的备份也带上你发的照片，但不带生成的图', async () => {
    const mine = nameOf((await saveUserPhoto(jpg(1)))!);
    await fs.writeFile(path.join(GENERATED_MEDIA_DIR, 'photo_1.png'), 'x');
    const res = await downloadBackup(new Request('http://127.0.0.1/api/backup?media=0'));
    const tar = gunzipSync(Buffer.from(await res.arrayBuffer())).toString('latin1');
    expect(tar).toContain(`media/${mine}`);
    expect(tar).not.toContain('media/photo_1.png');
  });

  it('灵魂包带着照片走，换一台电脑导入后还在', async () => {
    await storageRepo.saveConversation('lu-xi', [msg('a', (await saveUserPhoto(jpg(1)))!)]);
    const bundle = (await storageRepo.exportSoulBundle('lu-xi'))!;
    await fs.rm(GENERATED_MEDIA_DIR, { recursive: true });
    await storageRepo.importSoulBundle('lu-xi', bundle);
    const [m] = await storageRepo.getConversation('lu-xi');
    expect(m.imageUrl).toMatch(/^\/api\/media\/user_/);
    expect(await photoOf(m.imageUrl)).toEqual(jpg(1));
  });

  it('没用上的照片移进回收区后又发了一次：新的留着，多余的到期删掉', async () => {
    const url = (await saveUserPhoto(jpg(1)))!;
    const old = new Date(Date.now() - 2 * MIN_ORPHAN_AGE_MS);
    await fs.utimes(path.join(GENERATED_MEDIA_DIR, nameOf(url)), old, old);
    expect(await trashMedia([nameOf(url)])).toEqual([nameOf(url)]);
    await storageRepo.saveConversation('lu-xi', [msg('a', (await saveUserPhoto(jpg(1)))!)]);
    expect(await sweepMediaTrash()).toEqual({ restored: [], deleted: [] });
    expect((await sweepMediaTrash(Date.now() + TRASH_RETENTION_MS + 1000)).deleted).toEqual([nameOf(url)]);
    expect(await photoOf(url)).toEqual(jpg(1));
  });
});
