/**
 * 压缩已有图片：把 PNG 的内容原位换成 WebP，文件名不变，所以聊天、归档、朋友圈、快照和旧备份里的地址都不用改。
 * 原图先进回收目录，7 天内可以换回。
 *
 * 不另存进度：已经压缩过的看文件头就知道，中断后再点一次就接着做。
 * 你发的照片不动：那是唯一的一份，而且发送时已经缩小过。
 */
import crypto from 'crypto';
import { fs, path, renameFile } from '@/lib/node-io';
import { storageRepo } from '@/lib/storage/repository';
import { imageExtOf, pngToWebp } from './image-format';
import { linkIntoTrash, listMedia } from './media-cleanup';
import { GENERATED_MEDIA_DIR } from './media-dir';
import { isUserPhotoFile } from './user-photo';

/** 太小的不值得动 */
export const MIN_COMPACT_BYTES = 100 * 1024;
const SAMPLE_SIZE = 5;
/** 一次请求最多做这么久，页面收到进度后再要下一批 */
const BATCH_MS = 3000;

export interface CompactEstimate {
  count: number;
  bytes: number;
  /** 用几张试压推算的，压缩后大约还剩多少 */
  estimatedBytes: number;
}
export interface CompactBatch {
  done: number;
  /** 压不小或核对不上，保持原样的 */
  kept: number;
  savedBytes: number;
  /** 从这个文件名之后接着做；null 表示做完了 */
  next: string | null;
}

async function isPng(file: string): Promise<boolean> {
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return false;
  try {
    const head = Buffer.alloc(12);
    await handle.read(head, 0, 12, 0);
    return imageExtOf(head) === 'png';
  } finally {
    await handle.close();
  }
}

async function listCompactable(after = ''): Promise<Array<{ name: string; bytes: number }>> {
  const out: Array<{ name: string; bytes: number }> = [];
  for (const { name, bytes } of await listMedia()) {
    if (name <= after || bytes < MIN_COMPACT_BYTES || isUserPhotoFile(name)) continue;
    if (await isPng(path.join(GENERATED_MEDIA_DIR, name))) out.push({ name, bytes });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** 只试算，不改动任何文件 */
export async function estimateCompaction(): Promise<CompactEstimate> {
  const files = await listCompactable();
  const bytes = files.reduce((sum, f) => sum + f.bytes, 0);
  const bySize = [...files].sort((a, b) => a.bytes - b.bytes);
  const n = Math.min(SAMPLE_SIZE, bySize.length);
  let before = 0;
  let after = 0;
  for (let i = 0; i < n; i += 1) {
    const { name } = bySize[Math.floor(((i + 0.5) * bySize.length) / n)];
    const data = await fs.readFile(path.join(GENERATED_MEDIA_DIR, name)).catch(() => null);
    if (!data) continue;
    before += data.length;
    after += (await pngToWebp(data))?.length ?? data.length;
  }
  return { count: files.length, bytes, estimatedBytes: before ? Math.round((bytes * after) / before) : bytes };
}

/** 压缩一张，返回省了多少字节；保持原样时返回 0 */
async function compactOne(name: string): Promise<number> {
  const target = path.join(GENERATED_MEDIA_DIR, name);
  return storageRepo.withLock(`media:${name}`, async () => {
    const data = await fs.readFile(target).catch((err) => {
      // 刚被你移进回收目录
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    });
    const webp = data && (await pngToWebp(data));
    if (!webp) return 0;
    const tmp = path.join(GENERATED_MEDIA_DIR, `.${name}.${crypto.randomUUID()}.tmp`);
    try {
      const { atime, mtime } = await fs.stat(target);
      const file = await fs.open(tmp, 'wx');
      try {
        await file.writeFile(webp);
        await file.sync();
      } finally {
        await file.close();
      }
      // 沿用原来的时间：「可清理的图片」按它判断是不是刚生成的
      await fs.utimes(tmp, atime, mtime);
      // 原图先进回收目录，再整份替换：任何一步中断，原来的位置都是一张完整的图
      await linkIntoTrash(name);
      await renameFile(tmp, target);
      return data.length - webp.length;
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  });
}

export async function compactBatch(after = '', budgetMs = BATCH_MS): Promise<CompactBatch> {
  const files = await listCompactable(after);
  const started = Date.now();
  const batch: CompactBatch = { done: 0, kept: 0, savedBytes: 0, next: null };
  for (const [i, { name }] of files.entries()) {
    const saved = await compactOne(name);
    batch.savedBytes += saved;
    if (saved) batch.done += 1;
    else batch.kept += 1;
    if (i < files.length - 1 && Date.now() - started >= budgetMs) return { ...batch, next: name };
  }
  return batch;
}
