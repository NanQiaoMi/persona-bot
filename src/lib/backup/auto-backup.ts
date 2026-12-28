/**
 * 每周自动在本机备份一次（图片只含你发的照片），保留最近几份。
 *
 * 先写成 .partial，完整核对过才改成正式名字；中途退出留下的 .partial 下次清掉，列表里不会出现半份文件。
 * 这里只读写 .data/auto-backups/ 里自己命名的文件，你手动下载的备份不归它管。
 */
import crypto from 'crypto';
import { fs, path, renameFile } from '@/lib/node-io';
import { BackupError, type BackupPreview, backupWorkDir, cancelRestore, createBackupStream, inspectBackup } from '@/lib/backup/backup';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';

const DAY_MS = 24 * 60 * 60 * 1000;
export const AUTO_BACKUP_INTERVAL_MS = 7 * DAY_MS;
export const AUTO_BACKUP_KEEP = 3;
/** 没成功时隔多久再试，免得磁盘满的时候每小时都写一遍 */
const RETRY_MS = 6 * 60 * 60 * 1000;
/** 近期发现过损坏时，多留一份损坏之前的 */
const DAMAGE_HOLD_MS = 30 * DAY_MS;
const FILE_RE = /^personabot-auto-(\d{13})\.tar\.gz$/;

export interface AutoBackupInfo {
  /** 备份时间（毫秒），也是编号 */
  id: string;
  bytes: number;
}
interface State {
  running?: boolean;
  failure?: { at: number; message: string };
}

export const autoBackupDir = () => path.join(resolveDataRoot(), '.data', 'auto-backups');

/** 定时任务和接口可能分在不同的打包模块里，状态放在全局 */
function state(): State {
  const g = globalThis as { __personabotAutoBackup?: State };
  return (g.__personabotAutoBackup ??= {});
}

const listNames = () =>
  fs.readdir(autoBackupDir()).catch((err) => {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [] as string[];
    throw err;
  });

function fileOf(id: string): string {
  if (!/^\d{13}$/.test(id)) throw new BackupError('这份自动备份已经不在了', 404);
  return path.join(autoBackupDir(), `personabot-auto-${id}.tar.gz`);
}

/** 新的在前 */
export async function listAutoBackups(): Promise<AutoBackupInfo[]> {
  const ids = (await listNames()).flatMap((n) => FILE_RE.exec(n)?.[1] ?? []);
  const items = await Promise.all(
    ids.map(async (id) => ({ id, bytes: await fs.stat(fileOf(id)).then((s) => s.size, () => -1) }))
  );
  return items.filter((i) => i.bytes >= 0).sort((a, b) => b.id.localeCompare(a.id));
}

export async function getAutoBackupStatus(): Promise<{ list: AutoBackupInfo[]; error: string | null }> {
  return { list: await listAutoBackups(), error: state().failure?.message ?? null };
}

export async function deleteAutoBackup(id: string): Promise<void> {
  await fs.rm(fileOf(id), { force: true });
}

/** 复制到恢复用的临时区再核对，原备份不动 */
async function inspectFile(file: string): Promise<BackupPreview> {
  const workId = crypto.randomUUID();
  const dir = path.join(backupWorkDir(), workId);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await fs.copyFile(file, path.join(dir, 'upload.tar.gz'));
  } catch (err) {
    await cancelRestore(workId);
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') throw new BackupError('这份自动备份已经不在了', 404);
    throw err;
  }
  return inspectBackup(workId);
}

export const inspectAutoBackup = (id: string): Promise<BackupPreview> => inspectFile(fileOf(id));

/** 先把数据文件都读一遍：坏掉的会被改名留存并提示，不会混进备份 */
async function setAsideDamagedFiles(): Promise<void> {
  for (const { slug } of await storageRepo.listPersonas()) {
    await storageRepo.getPersona(slug);
    await storageRepo.getConversation(slug);
    await storageRepo.getMoments(slug);
    await storageRepo.getSceneAssets(slug);
    await storageRepo.getWorld(slug);
    await storageRepo.getDates(slug);
    await storageRepo.getMemoryState(slug);
  }
  await storageRepo.getMyMoments();
  for (const { id } of await storageRepo.listGroups()) {
    await storageRepo.getGroupConversation(id);
    await storageRepo.getGroupMemory(id);
  }
}

async function rotate(nowMs: number): Promise<void> {
  const list = await listAutoBackups();
  const keep = new Set(list.slice(0, AUTO_BACKUP_KEEP).map((b) => b.id));
  // 数据坏了没及时处理时，别让新备份把最后一份完好的挤掉
  const damagedAt = (await storageRepo.listDamagedFiles()).map((f) => Date.parse(f.at)).filter((t) => nowMs - t < DAMAGE_HOLD_MS);
  const intact = damagedAt.length > 0 && list.find((b) => Number(b.id) < Math.min(...damagedAt));
  if (intact) keep.add(intact.id);
  for (const { id } of list) if (!keep.has(id)) await deleteAutoBackup(id);
}

/** 到期就备份一次。返回新备份的编号；没到期、关掉了或上次刚失败过时返回 null */
export async function runAutoBackupIfDue(clock: () => number = Date.now): Promise<string | null> {
  const nowMs = clock();
  const s = state();
  if (s.running) return null;
  s.running = true;
  const partial = path.join(autoBackupDir(), `${nowMs}.partial`);
  try {
    // 上次写到一半退出留下的
    for (const n of await listNames()) if (n.endsWith('.partial')) await fs.rm(path.join(autoBackupDir(), n), { force: true });
    if ((await storageRepo.getSettings()).autoBackup === false) {
      s.failure = undefined;
      return null;
    }
    if (s.failure && nowMs >= s.failure.at && nowMs - s.failure.at < RETRY_MS) return null;
    // 时间在未来的（电脑时钟调错过）不算
    const last = (await listAutoBackups()).find((b) => Number(b.id) <= nowMs);
    if (last && nowMs - Number(last.id) < AUTO_BACKUP_INTERVAL_MS) return null;

    await fs.mkdir(autoBackupDir(), { recursive: true, mode: 0o700 });
    // 和恢复互斥：不备份换到一半的数据。聊天只在读到自己那个角色时等一下
    const madeAt = await storageRepo.withLock('backup-restore', async () => {
      await setAsideDamagedFiles();
      // 时间取在检查之后：刚发现的损坏必须早于这份备份，否则它会被当成损坏前的完好备份
      const at = clock();
      await fs.writeFile(partial, createBackupStream(false), { mode: 0o600, flag: 'wx' });
      return at;
    });
    await cancelRestore((await inspectFile(partial)).id);
    const handle = await fs.open(partial, 'r+');
    await handle.sync().finally(() => handle.close());
    const id = String(madeAt);
    await renameFile(partial, fileOf(id));
    s.failure = undefined;
    await rotate(nowMs);
    return id;
  } catch (err) {
    const full = (err as NodeJS.ErrnoException)?.code === 'ENOSPC';
    s.failure = { at: nowMs, message: full ? '磁盘空间不足，上次自动备份没有成功' : '上次自动备份没有成功，稍后会再试' };
    await fs.rm(partial, { force: true }).catch(() => {});
    throw err;
  } finally {
    s.running = false;
  }
}
