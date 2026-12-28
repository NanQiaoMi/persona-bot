import { fs, path, renameFile } from '@/lib/node-io';
import { autoBackupDir, runAutoBackupIfDue } from '@/lib/backup/auto-backup';
import { backupWorkDir, purgeExpiredBackupData } from '@/lib/backup/backup';
import { GENERATED_MEDIA_DIR } from '@/lib/grok/image-generator';
import { isUserPhotoFile } from '@/lib/media/user-photo';
import { SAFE_MEDIA_FILENAME_RE, ensureThumbnail, thumbnailPathFor } from '@/lib/media/thumbnails';
import { purgeOldUsage } from '@/lib/usage/usage-log';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 回收目录里保留多久，到期自动彻底删除 */
export const TRASH_RETENTION_MS = 7 * DAY_MS;
/** 刚生成的图可能还没写进聊天记录，一天内的不列入清理 */
export const MIN_ORPHAN_AGE_MS = DAY_MS;

export interface MediaFileInfo {
  name: string;
  bytes: number;
}
export interface TrashedMediaInfo extends MediaFileInfo {
  /** 自动彻底删除的时间（毫秒时间戳） */
  deleteAt: number;
  /** 压缩前的原图：同名的压缩版还在用着 */
  original: boolean;
}
export interface MediaUsage {
  total: { count: number; bytes: number };
  candidates: MediaFileInfo[];
  trash: TrashedMediaInfo[];
}

/** 回收目录里的文件名：移入时间（毫秒）__原文件名。时间写在名字里，不需要另存清单 */
const TRASH_NAME_RE = /^(\d{13})__(.+)$/;

function trashDir(): string {
  return path.join(resolveDataRoot(), '.data', 'media-trash');
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === 'ENOENT';
}

export async function listMedia(): Promise<Array<MediaFileInfo & { mtimeMs: number }>> {
  const names = await fs.readdir(GENERATED_MEDIA_DIR).catch((err) => {
    if (isMissing(err)) return [];
    throw err;
  });
  const files = await Promise.all(
    names.filter((name) => SAFE_MEDIA_FILENAME_RE.test(name)).map(async (name) => {
      const stat = await fs.stat(path.join(GENERATED_MEDIA_DIR, name)).catch(() => null);
      return stat?.isFile() ? { name, bytes: stat.size, mtimeMs: stat.mtimeMs } : null;
    })
  );
  return files.filter((f) => f !== null);
}

interface TrashEntry extends TrashedMediaInfo {
  file: string;
}

async function listTrash(): Promise<TrashEntry[]> {
  const files = await fs.readdir(trashDir()).catch((err) => {
    if (isMissing(err)) return [];
    throw err;
  });
  const entries = await Promise.all(
    files.map(async (file) => {
      const match = TRASH_NAME_RE.exec(file);
      if (!match || !SAFE_MEDIA_FILENAME_RE.test(match[2])) return null;
      const stat = await fs.stat(path.join(trashDir(), file)).catch(() => null);
      if (!stat?.isFile()) return null;
      const live = await fs.access(path.join(GENERATED_MEDIA_DIR, match[2])).then(() => true, () => false);
      return {
        file,
        name: match[2],
        bytes: stat.size,
        deleteAt: Number(match[1]) + TRASH_RETENTION_MS,
        // 你发的照片从不压缩；同名并存只说明同一张又发了一次
        original: live && !isUserPhotoFile(match[2]),
      };
    })
  );
  return entries.filter((e) => e !== null).sort((a, b) => a.deleteAt - b.deleteAt);
}

/**
 * 找出 names 里仍被用到的文件：在全部数据文件（单聊、群聊、朋友圈、头像与参考图、场景资产、快照、设置……）
 * 里直接搜文件名，而不是逐个字段去查，以后新增引用位置也不会漏。
 * 有任何一个数据文件读不了就抛错：宁可这次不清理，也不能把还在用的图当成没用。
 */
export async function findReferencedMedia(names: Iterable<string>): Promise<Set<string>> {
  const pending = new Set(names);
  const referenced = new Set<string>();
  if (pending.size === 0) return referenced;

  const root = resolveDataRoot();
  const skip = new Set([path.resolve(GENERATED_MEDIA_DIR), path.resolve(trashDir()), path.resolve(backupWorkDir()), path.resolve(autoBackupDir())]);
  const visited = new Set<string>();

  const walk = async (dir: string): Promise<void> => {
    const real = await fs.realpath(dir);
    if (visited.has(real)) return;
    visited.add(real);
    for (const entry of await fs.readdir(dir)) {
      const full = path.join(dir, entry);
      if (skip.has(path.resolve(full))) continue;
      try {
        // stat 会跟随软链接，链接出去的数据也算数
        const stat = await fs.stat(full);
        if (stat.isDirectory()) {
          await walk(full);
        } else if (stat.isFile()) {
          const content = await fs.readFile(full, 'utf-8');
          for (const name of pending) {
            if (!content.includes(name)) continue;
            referenced.add(name);
            pending.delete(name);
          }
        }
      } catch (err) {
        // 扫描途中被删掉的文件（如原子写入的临时文件）不影响结果
        if (!isMissing(err)) throw err;
      }
      if (pending.size === 0) return;
    }
  };

  // 目录不存在说明数据位置不对，直接报错，不能当成「没有任何引用」
  await walk(path.join(root, 'exes'));
  await walk(path.join(root, '.data'));
  return referenced;
}

async function findCandidates(
  media: Array<MediaFileInfo & { mtimeMs: number }>,
  nowMs: number
): Promise<MediaFileInfo[]> {
  const old = media.filter((f) => nowMs - f.mtimeMs >= MIN_ORPHAN_AGE_MS);
  const referenced = await findReferencedMedia(old.map((f) => f.name));
  return old
    .filter((f) => !referenced.has(f.name))
    .sort((a, b) => b.bytes - a.bytes)
    .map(({ name, bytes }) => ({ name, bytes }));
}

/** 只统计，不改动任何文件 */
export async function getMediaUsage(nowMs = Date.now()): Promise<MediaUsage> {
  const [media, trash] = await Promise.all([listMedia(), listTrash()]);
  return {
    total: { count: media.length, bytes: media.reduce((sum, f) => sum + f.bytes, 0) },
    candidates: await findCandidates(media, nowMs),
    trash: trash.map(({ name, bytes, deleteAt, original }) => ({ name, bytes, deleteAt, original })),
  };
}

/** 把一张图的原图留一份在回收目录，原来的位置不动；随后由压缩版替换 */
export async function linkIntoTrash(name: string, nowMs = Date.now()): Promise<void> {
  await fs.mkdir(trashDir(), { recursive: true });
  await fs.link(path.join(GENERATED_MEDIA_DIR, name), path.join(trashDir(), `${nowMs}__${name}`));
}

/** 移入回收目录。动手前重新查一遍引用：页面打开期间又被用上的图不会动 */
export async function trashMedia(names: string[], nowMs = Date.now()): Promise<string[]> {
  const wanted = new Set(names);
  const media = (await listMedia()).filter((f) => wanted.has(f.name));
  const candidates = await findCandidates(media, nowMs);
  if (candidates.length === 0) return [];
  await fs.mkdir(trashDir(), { recursive: true });
  const moved: string[] = [];
  for (const { name } of candidates) {
    // 先备好缩略图，回收列表里还能看到是哪张
    await ensureThumbnail(GENERATED_MEDIA_DIR, name).catch(() => null);
    try {
      await renameFile(path.join(GENERATED_MEDIA_DIR, name), path.join(trashDir(), `${nowMs}__${name}`));
      moved.push(name);
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  return moved;
}

async function restoreEntry(entry: TrashEntry): Promise<boolean> {
  const target = path.join(GENERATED_MEDIA_DIR, entry.name);
  try {
    await fs.mkdir(GENERATED_MEDIA_DIR, { recursive: true });
    // link 在目标已存在时会失败，不会覆盖现有文件
    await fs.link(path.join(trashDir(), entry.file), target);
    await fs.unlink(path.join(trashDir(), entry.file));
    return true;
  } catch (err) {
    if (isMissing(err) || (err as NodeJS.ErrnoException)?.code === 'EEXIST') return false;
    throw err;
  }
}

export async function restoreMedia(names: string[]): Promise<string[]> {
  const wanted = new Set(names);
  const restored: string[] = [];
  for (const entry of await listTrash()) {
    if (wanted.has(entry.name) && !entry.original && (await restoreEntry(entry))) restored.push(entry.name);
  }
  return restored;
}

/** 用压缩前的原图换回压缩版。整份替换，中途不会缺图 */
export async function restoreOriginals(names: string[]): Promise<string[]> {
  const wanted = new Set(names);
  const restored: string[] = [];
  for (const entry of await listTrash()) {
    if (!entry.original || !wanted.has(entry.name)) continue;
    await storageRepo.withLock(`media:${entry.name}`, () =>
      renameFile(path.join(trashDir(), entry.file), path.join(GENERATED_MEDIA_DIR, entry.name))
    );
    restored.push(entry.name);
  }
  return restored;
}

/** 定时执行：回收目录里又被用到的图自动放回；其余满 7 天的彻底删除 */
export async function sweepMediaTrash(
  nowMs = Date.now()
): Promise<{ restored: string[]; deleted: string[] }> {
  const trash = await listTrash();
  const referenced = await findReferencedMedia(trash.map((e) => e.name));
  const restored: string[] = [];
  const deleted: string[] = [];
  for (const entry of trash) {
    // 又用上了就放回；原位置已经有同一张（比如同一张照片又发了一次）时放不回去，到期照常删掉这份多余的
    if (referenced.has(entry.name) && (await restoreEntry(entry))) {
      restored.push(entry.name);
    } else if (nowMs >= entry.deleteAt) {
      await fs.rm(path.join(trashDir(), entry.file), { force: true });
      if (!entry.original) await fs.rm(thumbnailPathFor(GENERATED_MEDIA_DIR, entry.name), { force: true });
      deleted.push(entry.name);
    }
  }
  return { restored, deleted };
}

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** 先把旧聊天里嵌着的照片转存成文件；再清理媒体回收目录、清空满 7 天的聊天，恢复备份时换下的旧数据，以及过期的用量日志；到期时做每周自动备份。服务启动一分钟后跑一次，之后每小时一次；电脑关着时错过的，下次启动会补上 */
export function startMediaTrashSweeper(): void {
  const store = globalThis as { __personabotMediaSweeper?: boolean };
  if (store.__personabotMediaSweeper) return;
  store.__personabotMediaSweeper = true;
  const run = () =>
    void storageRepo
      .externalizeStoredPhotos()
      .then((changed) => {
        if (changed) console.info(`[storage] 已把 ${changed} 个聊天文件里的照片转存成单独的文件`);
      })
      .catch((err) => console.warn('[storage] 照片转存没做完，下次再试：', err))
      .then(() => storageRepo.purgeExpiredClearedHistory())
      .then((purged) => {
        if (purged) console.info(`[history] 彻底删除 ${purged} 份清空满 7 天的聊天`);
      })
      .catch((err) => console.warn('[history] 本次清理已跳过：', err))
      .then(() => purgeExpiredBackupData())
      .then((purged) => {
        if (purged) console.info(`[backup] 彻底删除 ${purged} 份满 7 天的恢复前旧数据`);
      })
      .catch((err) => console.warn('[backup] 本次清理已跳过：', err))
      .then(() => runAutoBackupIfDue())
      .then((id) => {
        if (id) console.info('[backup] 已完成每周自动备份');
      })
      .catch((err) => console.warn('[backup] 自动备份没有成功：', err))
      .then(() => purgeOldUsage())
      .catch((err) => console.warn('[usage] 本次清理已跳过：', err))
      .then(() => sweepMediaTrash())
      .then(({ restored, deleted }) => {
        if (restored.length || deleted.length) {
          console.info(`[media-cleanup] 放回 ${restored.length} 张，彻底删除 ${deleted.length} 张`);
        }
      })
      .catch((err) => console.warn('[media-cleanup] 本次清理已跳过：', err));
  setTimeout(run, 60_000).unref();
  setInterval(run, SWEEP_INTERVAL_MS).unref();
}
