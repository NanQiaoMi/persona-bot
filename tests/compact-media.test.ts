import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getImage } from '@/app/api/media/[filename]/route';
import { POST as cleanup } from '@/app/api/media/cleanup/route';
import { GET, POST } from '@/app/api/media/compact/route';
import { saveGeneratedMediaBuffer } from '@/lib/grok/image-generator';
import { compactBatch, estimateCompaction } from '@/lib/media/compact-media';
import { imageExtOf, pngToWebp, webpToPng } from '@/lib/media/image-format';
import { TRASH_RETENTION_MS, getMediaUsage, restoreMedia, restoreOriginals, sweepMediaTrash } from '@/lib/media/media-cleanup';
import { GENERATED_MEDIA_DIR } from '@/lib/media/media-dir';
import { loadLocalImageAsDataUrl } from '@/lib/persona/appearance-evolution';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';

const file = (name: string) => path.join(GENERATED_MEDIA_DIR, name);
const read = (name: string) => fs.readFile(file(name));
let photo: Buffer;

beforeEach(async () => {
  if (!photo) {
    // 有噪点的渐变，和照片一样 PNG 压不小
    const noise = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 120, sigma: 12 } } }).png().toBuffer();
    photo = await sharp(noise).composite([{ input: Buffer.from('<svg width="320" height="240"><rect width="160" height="240" fill="#e80" fill-opacity=".5"/></svg>') }]).png().toBuffer();
  }
  await fs.rm(path.join(resolveDataRoot(), '.data', 'media-trash'), { recursive: true, force: true });
  await fs.rm(GENERATED_MEDIA_DIR, { recursive: true, force: true });
  await fs.mkdir(GENERATED_MEDIA_DIR, { recursive: true });
});
afterEach(() => vi.restoreAllMocks());

describe('新图', () => {
  it('PNG 存成更小的 WebP；坏数据和 JPG 原样保存', async () => {
    const url = await saveGeneratedMediaBuffer(photo, 'png', 'photo');
    expect(url).toMatch(/^\/api\/media\/photo_.*\.webp$/);
    const saved = await read(url.slice(11));
    expect(imageExtOf(saved)).toBe('webp');
    expect(saved.length).toBeLessThan(photo.length * 0.9);

    const broken = Buffer.concat([photo.subarray(0, 200), Buffer.alloc(500)]);
    const kept = await saveGeneratedMediaBuffer(broken, 'png', 'photo');
    expect(kept).toMatch(/\.png$/);
    expect((await read(kept.slice(11))).equals(broken)).toBe(true);
    const jpg = await sharp(photo).jpeg().toBuffer();
    expect((await read((await saveGeneratedMediaBuffer(jpg, 'jpg')).slice(11))).equals(jpg)).toBe(true);
  });

  it('透明保留，尺寸不变；发给生图服务前能换回 PNG', async () => {
    const clear = await sharp(photo).removeAlpha().ensureAlpha(0.5).png().toBuffer();
    const webp = (await pngToWebp(clear))!;
    expect(await sharp(webp).metadata()).toMatchObject({ width: 320, height: 240, hasAlpha: true });
    expect(imageExtOf(await webpToPng(webp))).toBe('png');
  });
});

describe('压缩已有图片', () => {
  it('先估算不改动；压缩后地址不变、格式报对，时间不变，再点一次没有可做的', async () => {
    await fs.writeFile(file('photo_1.png'), photo);
    await fs.writeFile(file('photo_2.png'), photo);
    const old = new Date('2026-12-01T00:00:00Z');
    await fs.utimes(file('photo_1.png'), old, old);

    const { estimate } = await (await GET()).json();
    expect(estimate).toMatchObject({ count: 2, bytes: photo.length * 2 });
    expect(estimate.estimatedBytes).toBeLessThan(photo.length * 1.8);
    expect((await read('photo_1.png')).equals(photo)).toBe(true);

    const { batch } = await (await POST(new Request('http://x', { method: 'POST', body: '{"after":""}' }))).json();
    expect(batch).toMatchObject({ done: 2, kept: 0, next: null });
    expect(batch.savedBytes).toBeGreaterThan(0);
    expect((await fs.stat(file('photo_1.png'))).mtime).toEqual(old);

    const res = await getImage(new Request('http://x/photo_1.png'), { params: Promise.resolve({ filename: 'photo_1.png' }) });
    expect(res.headers.get('Content-Type')).toBe('image/webp');
    expect(await loadLocalImageAsDataUrl('/api/media/photo_1.png')).toMatch(/^data:image\/webp;/);
    expect((await estimateCompaction()).count).toBe(0);
    expect((await fs.readdir(GENERATED_MEDIA_DIR)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('你发的照片、小图、已是 WebP 或 JPG 的都不动', async () => {
    const user = `user_${'a'.repeat(32)}.png`;
    await fs.writeFile(file(user), photo);
    await fs.writeFile(file('small_1.png'), photo.subarray(0, 5000));
    await fs.writeFile(file('photo_3.jpg'), await sharp(photo).resize(1600).jpeg({ quality: 100 }).toBuffer());
    expect((await estimateCompaction()).count).toBe(0);
    expect(await compactBatch()).toMatchObject({ done: 0, kept: 0 });
    expect((await read(user)).equals(photo)).toBe(true);
  });

  it('分批做，中断后接着做；坏图跳过，不挡后面的', async () => {
    const broken = Buffer.concat([photo.subarray(0, 300), Buffer.alloc(200_000)]);
    await fs.writeFile(file('a_1.png'), photo);
    await fs.writeFile(file('b_1.png'), broken);
    await fs.writeFile(file('c_1.png'), photo);
    expect(await compactBatch('', 0)).toMatchObject({ done: 1, next: 'a_1.png' });
    // 页面关掉后重新开始
    expect(await compactBatch('', 0)).toMatchObject({ done: 0, kept: 1, next: 'b_1.png' });
    expect(await compactBatch('b_1.png', 0)).toMatchObject({ done: 1, next: null });
    expect((await read('b_1.png')).equals(broken)).toBe(true);
  });

  it('替换那一步失败：原图还在原处，没有残留，可以再来', async () => {
    await fs.writeFile(file('photo_1.png'), photo);
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }));
    const res = await POST(new Request('http://x', { method: 'POST', body: '{"after":""}' }));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain('磁盘空间不够');
    expect((await read('photo_1.png')).equals(photo)).toBe(true);
    expect((await fs.readdir(GENERATED_MEDIA_DIR)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(await compactBatch()).toMatchObject({ done: 1 });
  });

  it('原图 7 天内能换回，普通「恢复」不会碰它；到期只删原图', async () => {
    await fs.writeFile(file('photo_1.png'), photo);
    await storageRepo.saveConversation('lu-xi', [
      { id: 'm', role: 'assistant', content: '看', timestamp: new Date().toISOString(), mediaCards: [{ type: 'photo', caption: 'x', imageUrl: '/api/media/photo_1.png' }] },
    ]);
    await compactBatch();
    const [entry] = (await getMediaUsage()).trash;
    expect(entry).toMatchObject({ name: 'photo_1.png', original: true, bytes: photo.length });
    expect(await restoreMedia(['photo_1.png'])).toEqual([]);
    expect((await sweepMediaTrash()).deleted).toEqual([]);

    const res = await cleanup(new Request('http://x', { method: 'POST', body: JSON.stringify({ action: 'restore-originals', names: ['photo_1.png'] }) }));
    expect((await res.json()).done).toEqual(['photo_1.png']);
    expect((await read('photo_1.png')).equals(photo)).toBe(true);
    expect((await getMediaUsage()).trash).toEqual([]);

    await compactBatch();
    expect((await sweepMediaTrash(Date.now() + TRASH_RETENTION_MS + 1000)).deleted).toEqual(['photo_1.png']);
    expect(imageExtOf(await read('photo_1.png'))).toBe('webp');
    expect(await restoreOriginals(['photo_1.png'])).toEqual([]);
  });

  it('参数不对时不做', async () => {
    expect((await POST(new Request('http://x', { method: 'POST', body: '{}' }))).status).toBe(400);
    expect((await cleanup(new Request('http://x', { method: 'POST', body: '{"action":"constructor","names":[]}' }))).status).toBe(400);
  });
});
