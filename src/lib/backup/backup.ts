/**
 * 整体备份与恢复。
 *
 * 备份：角色、聊天、群、设置、你发的照片（可选其余图片）打成一个 .tar.gz，末尾附清单（每个文件的大小与校验和）。
 * 恢复：先完整解到临时区核对，任何一处不对就整份丢弃；通过后按「一个角色 / 一个群 / 一张图」整体替换，
 * 换下来的旧数据移进回退区，7 天内可以撤回。备份里没有的角色和群保持原样，不会被删。
 */
import crypto from 'crypto';
import { createReadStream, fs, path, renameFile } from '@/lib/node-io';
import { pipeline, Readable } from 'stream';
import { createGunzip, createGzip } from 'zlib';
import { BackupFormatError, readTar, TAR_END, tarEntry } from '@/lib/backup/tar';
import { hasAnyInflight } from '@/lib/chat/inflight';
import { GENERATED_MEDIA_DIR } from '@/lib/grok/image-generator';
import { isUserPhotoFile } from '@/lib/media/user-photo';
import { SAFE_MEDIA_FILENAME_RE, thumbnailPathFor } from '@/lib/media/thumbnails';
import { joinHistory, readArchive } from '@/lib/storage/history-archive';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';
import { parseSettingsFields } from '@/lib/storage/settings-patch';
import type { ConversationMessage, RuntimeSettings } from '@/lib/storage/types';

const FORMAT = 'personabot-backup';
const VERSION = 1;
const MANIFEST = 'manifest.json';
const DAY_MS = 24 * 60 * 60 * 1000;
/** 恢复时换下来的旧数据保留多久 */
export const ROLLBACK_RETENTION_MS = 7 * DAY_MS;
/** 传了一半、或看完预览没恢复的临时文件保留多久 */
const WORK_RETENTION_MS = DAY_MS;
export const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024;
const LIMITS = { maxFileBytes: 64 * 1024 * 1024, maxTotalBytes: 6 * 1024 * 1024 * 1024, maxFiles: 200_000 };

/** 角色与群目录里允许的名字；备份和恢复用同一套规则，能备份出来的就一定能恢复 */
const DIR_RE = /^[a-z0-9\u4e00-\u9fa5_-]+$/;
const SUBDIR_RE = /^[A-Za-z0-9\u4e00-\u9fa5_-]+$/;
const FILE_RE = /^[A-Za-z0-9\u4e00-\u9fa5_-]+\.(json|jsonl|md)$/;
/** 清空的聊天本来就要到期删除；原始聊天语料按约定只留在本机。都不进备份，恢复时保留本机现有的 */
const LOCAL_ONLY_RE = /^(corpus\.json|history-cleared-\d+)$/;

const SETTING_FIELDS = [
  'llmProvider', 'llmBaseUrl', 'llmModel', 'imageModel', 'enableAutoSticker', 'enableAutoPhoto', 'searchProvider',
  'searchGatewayUrl', 'defaultThinkMode', 'defaultDeepSearch', 'theme', 'backgroundNotify', 'aboutMe', 'backgroundLimits',
  'autoBackup',
] as const satisfies ReadonlyArray<keyof RuntimeSettings>;

/** moments：你发的朋友圈，只有一个文件 */
type UnitKind = 'persona' | 'group' | 'media' | 'settings' | 'moments';
const MY_MOMENTS = 'my-moments.json';
interface Unit {
  kind: UnitKind;
  id: string;
}

/** 用户看得懂、可以直接显示的错误 */
export class BackupError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'BackupError';
  }
}

const dataDir = () => path.join(resolveDataRoot(), '.data');
export const backupWorkDir = () => path.join(dataDir(), 'backup-work');
const rollbackRoot = () => path.join(dataDir(), 'restore-rollback');

function unitPath({ kind, id }: Unit): string {
  switch (kind) {
    case 'persona':
      return path.join(resolveDataRoot(), 'exes', id);
    case 'group':
      return path.join(dataDir(), 'groups', id);
    case 'media':
      return path.join(GENERATED_MEDIA_DIR, id);
    case 'settings':
      return path.join(dataDir(), 'settings.json');
    case 'moments':
      return path.join(dataDir(), MY_MOMENTS);
  }
}

/** 在备份包、临时区和回退区里的相对位置 */
function unitEntry({ kind, id }: Unit): string {
  if (kind === 'moments') return MY_MOMENTS;
  return kind === 'settings' ? 'settings.json' : `${{ persona: 'exes', group: 'groups', media: 'media' }[kind]}/${id}`;
}

/** 备份包里的路径属于哪个单元；不认识的路径（含 ..、绝对路径、隐藏文件）返回 null */
export function unitOfEntry(name: string): Unit | null {
  if (name === 'settings.json') return { kind: 'settings', id: '' };
  if (name === MY_MOMENTS) return { kind: 'moments', id: '' };
  const [top, id, ...rest] = name.split('/');
  if (top === 'media') return rest.length === 0 && SAFE_MEDIA_FILENAME_RE.test(id ?? '') ? { kind: 'media', id } : null;
  if ((top !== 'exes' && top !== 'groups') || !DIR_RE.test(id ?? '')) return null;
  const file = rest.pop();
  if (!file || !FILE_RE.test(file) || rest.length > 3 || !rest.every((d) => SUBDIR_RE.test(d))) return null;
  if (LOCAL_ONLY_RE.test(rest[0] ?? file)) return null;
  return { kind: top === 'exes' ? 'persona' : 'group', id };
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === 'ENOENT';
const exists = (p: string) => fs.lstat(p).then(() => true, (err) => (isMissing(err) ? false : Promise.reject(err)));
const readdir = (p: string) =>
  fs.readdir(p, { withFileTypes: true }).catch((err) => (isMissing(err) ? [] : Promise.reject(err)));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const sha256 = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');

function exclusive<T>(unit: Unit, fn: () => Promise<T>): Promise<T> {
  if (unit.kind === 'persona') return storageRepo.withPersonaExclusive(unit.id, fn);
  if (unit.kind === 'group') return storageRepo.withGroupExclusive(unit.id, fn);
  return storageRepo.withLock(unit.kind === 'settings' ? 'settings' : unit.kind === 'moments' ? 'my-moments' : `media:${unit.id}`, fn);
}

// ---------------- 备份 ----------------

async function listUnits(kind: 'persona' | 'group'): Promise<Unit[]> {
  const entries = await readdir(path.dirname(unitPath({ kind, id: 'x' })));
  return entries.filter((e) => e.isDirectory() && DIR_RE.test(e.name)).map((e) => ({ kind, id: e.name }));
}

async function listMediaFiles(): Promise<string[]> {
  return (await readdir(GENERATED_MEDIA_DIR)).filter((e) => e.isFile() && SAFE_MEDIA_FILENAME_RE.test(e.name)).map((e) => e.name);
}

async function collectFiles(dir: string, prefix: string): Promise<Array<{ name: string; data: Buffer }>> {
  const out: Array<{ name: string; data: Buffer }> = [];
  for (const e of (await readdir(dir)).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = `${prefix}/${e.name}`;
    if (e.isDirectory()) out.push(...(await collectFiles(path.join(dir, e.name), name)));
    else if (e.isFile() && unitOfEntry(name)) out.push({ name, data: await fs.readFile(path.join(dir, e.name)) });
  }
  return out;
}

/** 地址里若写了账号口令或参数，一并去掉 */
function withoutCredentials(url: string): string {
  try {
    const u = new URL(url);
    if (!u.username && !u.password && !u.search && !u.hash) return url;
    u.username = u.password = u.search = u.hash = '';
    return u.toString();
  } catch {
    return '';
  }
}

/** 只留非密钥字段，而且必须是恢复时能通过校验的：不能因为一项旧设置不合规，整份备份就恢复不了 */
function portableSettings(settings: RuntimeSettings): Partial<RuntimeSettings> {
  const urls = {
    llmBaseUrl: withoutCredentials(settings.llmBaseUrl),
    searchGatewayUrl: withoutCredentials(settings.searchGatewayUrl || ''),
  };
  const out: Partial<RuntimeSettings> = {};
  for (const key of SETTING_FIELDS) {
    const parsed = parseSettingsFields({ [key]: { ...settings, ...urls }[key] });
    if ('patch' in parsed) Object.assign(out, parsed.patch);
  }
  return out;
}

async function* backupEntries(includeMedia: boolean): AsyncGenerator<Buffer> {
  const files: Array<{ path: string; size: number; sha256: string }> = [];
  const entry = (name: string, data: Buffer): Buffer => {
    if (data.length > LIMITS.maxFileBytes) throw new Error(`文件过大，无法备份：${name}`);
    files.push({ path: name, size: data.length, sha256: sha256(data) });
    return tarEntry(name, data);
  };

  await storageRepo.listPersonas();
  // 旧版群索引先迁成一群一目录
  await storageRepo.listGroups();
  for (const unit of [...(await listUnits('persona')), ...(await listUnits('group'))]) {
    // 一次读完一个角色再放开，保证主文件与归档对得上，下载慢也不会一直占着锁
    const collected = await exclusive(unit, () => collectFiles(unitPath(unit), unitEntry(unit)));
    const required = `${unitEntry(unit)}/${unit.kind === 'persona' ? 'meta' : 'group'}.json`;
    // 残缺的目录（删到一半留下的）应用本来就不认，不备份
    if (!collected.some((f) => f.name === required)) continue;
    for (const f of collected) yield entry(f.name, f.data);
  }
  yield entry('settings.json', Buffer.from(JSON.stringify(portableSettings(await storageRepo.getSettings()), null, 2)));
  const moments = await storageRepo.getMyMoments();
  if (moments.length > 0) yield entry(MY_MOMENTS, Buffer.from(JSON.stringify(moments, null, 2)));
  // 你发的照片没法重新生成，不选图片也带上
  for (const name of (await listMediaFiles()).filter((n) => includeMedia || isUserPhotoFile(n))) {
    const data = await fs.readFile(path.join(GENERATED_MEDIA_DIR, name)).catch((err) => {
      if (isMissing(err)) return null;
      throw err;
    });
    if (data) yield entry(`media/${name}`, data);
  }
  const manifest = { format: FORMAT, version: VERSION, createdAt: new Date().toISOString(), includesMedia: includeMedia, files };
  yield tarEntry(MANIFEST, Buffer.from(JSON.stringify(manifest)));
  yield TAR_END;
}

/** 边读边压缩边下载，不在内存里攒整包。中途出错会断开下载，不会给出一份看似完整的残缺备份 */
export function createBackupStream(includeMedia: boolean): Readable {
  const gzip = createGzip({ level: includeMedia ? 1 : 6 });
  pipeline(Readable.from(backupEntries(includeMedia), { highWaterMark: 1 }), gzip, (err) => {
    if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('[backup] 备份中断：', err);
  });
  return gzip;
}

// ---------------- 上传与核对 ----------------

const WORK_ID_RE = /^[0-9a-f-]{36}$/;

function workPath(id: string, ...rest: string[]): string {
  if (!WORK_ID_RE.test(id)) throw new BackupError('这次恢复已失效，请重新选择备份文件', 404);
  return path.join(backupWorkDir(), id, ...rest);
}

/** 分块接收：网页端把大文件切成小块依次上传。返回已收到的总字节数 */
export async function receiveChunk(id: string | null, offset: number, chunk: Buffer): Promise<{ id: string; received: number }> {
  if (chunk.length > MAX_CHUNK_BYTES) throw new BackupError('上传的分块过大', 413);
  const workId = id ?? crypto.randomUUID();
  const file = workPath(workId, 'upload.tar.gz');
  return storageRepo.withLock(`backup-upload:${workId}`, async () => {
    if (id === null) await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const size = await fs.stat(file).then((s) => s.size, () => (id === null ? 0 : -1));
    if (size === -1) throw new BackupError('这次恢复已失效，请重新选择备份文件', 404);
    if (size !== offset) throw new BackupError('上传顺序不对，请重新选择备份文件', 409);
    if (size + chunk.length > MAX_UPLOAD_BYTES) throw new BackupError('备份文件过大', 413);
    await fs.appendFile(file, chunk, { mode: 0o600 });
    return { id: workId, received: size + chunk.length };
  });
}

export interface BackupPreview {
  id: string;
  createdAt: string;
  includesMedia: boolean;
  personas: PreviewItem[];
  groups: PreviewItem[];
  /** 你发的朋友圈：备份里和本机各有几条 */
  moments: { backup: number; current: number } | null;
  media: { added: number; replaced: number };
  settings: { llmBaseUrl: string; llmModel: string; clearsKey: boolean } | null;
}
export interface PreviewItem {
  id: string;
  name: string;
  /** 本机已有同一个：恢复会整个换掉 */
  replaces: boolean;
  backupMessages: number;
  currentMessages: number;
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8'));
  } catch (err) {
    if (isMissing(err)) return undefined;
    throw new BackupFormatError();
  }
}

async function countMessages(dir: string): Promise<number> {
  const recent = await readJson(path.join(dir, 'conversations.json'));
  if (recent !== undefined && !(Array.isArray(recent) && recent.every(isRecord))) throw new BackupFormatError();
  return joinHistory(await readArchive(dir), (recent ?? []) as unknown as ConversationMessage[]).length;
}

/** 解到临时区并逐个核对；返回备份信息。任何不符都抛错 */
async function extractAndVerify(id: string): Promise<{ createdAt: string; includesMedia: boolean; units: Unit[] }> {
  const root = workPath(id, 'files');
  const seen = new Map<string, { size: number; sha256: string }>();
  const units = new Map<string, Unit>();
  let manifest: unknown;
  const gunzip = createGunzip();
  pipeline(createReadStream(workPath(id, 'upload.tar.gz')), gunzip, () => {});
  for await (const { name, data } of readTar(gunzip, LIMITS)) {
    // 清单必须是最后一个文件
    if (manifest !== undefined) throw new BackupFormatError();
    if (name === MANIFEST) {
      try {
        manifest = JSON.parse(data.toString('utf-8'));
      } catch {
        throw new BackupFormatError();
      }
      continue;
    }
    const unit = unitOfEntry(name);
    if (!unit) throw new BackupFormatError('备份里有不认识的文件，已停止恢复');
    const target = path.join(root, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    // wx：同名（含只差大小写）的文件出现两次就拒绝
    await fs.writeFile(target, data, { flag: 'wx', mode: 0o600 });
    seen.set(name, { size: data.length, sha256: sha256(data) });
    units.set(unitEntry(unit), unit);
  }

  if (!isRecord(manifest) || manifest.format !== FORMAT) throw new BackupFormatError('这不是 PersonaBot 的备份文件');
  if (manifest.version !== VERSION) throw new BackupFormatError('这份备份来自更新的版本，请先升级再恢复');
  if (!Array.isArray(manifest.files) || manifest.files.length !== seen.size) throw new BackupFormatError();
  const listed = new Set<string>();
  for (const f of manifest.files as unknown[]) {
    const got = isRecord(f) && typeof f.path === 'string' ? seen.get(f.path) : undefined;
    if (!got || !isRecord(f) || got.size !== f.size || got.sha256 !== f.sha256) throw new BackupFormatError();
    listed.add(f.path as string);
  }
  if (listed.size !== seen.size) throw new BackupFormatError();
  return {
    createdAt: typeof manifest.createdAt === 'string' ? manifest.createdAt : '',
    includesMedia: manifest.includesMedia === true,
    units: [...units.values()],
  };
}

async function previewItem(unit: Unit, root: string): Promise<PreviewItem> {
  const staged = path.join(root, unitEntry(unit));
  const meta = await readJson(path.join(staged, unit.kind === 'persona' ? 'meta.json' : 'group.json'));
  const ownId = isRecord(meta) ? (unit.kind === 'persona' ? meta.slug : meta.id) : undefined;
  if (!isRecord(meta) || ownId !== unit.id || typeof meta.name !== 'string') throw new BackupFormatError();
  if (unit.kind === 'group' && !(Array.isArray(meta.memberSlugs) && meta.memberSlugs.every((s) => typeof s === 'string'))) {
    throw new BackupFormatError();
  }
  const current = unitPath(unit);
  const replaces = await exists(current);
  return {
    id: unit.id,
    name: meta.name,
    replaces,
    backupMessages: await countMessages(staged),
    // 本机那份读不了也不该挡住恢复
    currentMessages: replaces ? await exclusive(unit, () => countMessages(current)).catch(() => 0) : 0,
  };
}

async function stagedSettings(root: string): Promise<{ patch: Partial<RuntimeSettings>; clearsKey: boolean } | null> {
  const raw = await readJson(path.join(root, 'settings.json'));
  if (raw === undefined) return null;
  if (!isRecord(raw)) throw new BackupFormatError();
  // 只取认识的非密钥字段：就算有人往备份里塞了 Key，也不会写进来
  const parsed = parseSettingsFields(Object.fromEntries(SETTING_FIELDS.map((k) => [k, raw[k]])));
  if ('error' in parsed) throw new BackupFormatError(`备份里的设置有问题：${parsed.error}`);
  const current = await storageRepo.getSettings();
  // 地址变了就清掉已存的 Key，免得发给另一个服务。末尾斜杠之类的写法差异不算变
  const now = portableSettings(current);
  const next = { ...now, ...parsed.patch };
  const clearsKey = next.llmBaseUrl !== now.llmBaseUrl || next.searchGatewayUrl !== now.searchGatewayUrl;
  return { patch: parsed.patch, clearsKey };
}

async function stagedMoments(root: string): Promise<BackupPreview['moments']> {
  const raw = await readJson(path.join(root, MY_MOMENTS));
  if (raw === undefined) return null;
  const ok = (p: unknown) =>
    isRecord(p) &&
    typeof p.id === 'string' &&
    typeof p.content === 'string' &&
    typeof p.createdAt === 'string' &&
    (p.visibleTo === 'all' || Array.isArray(p.visibleTo)) &&
    [p.likes, p.comments, p.pending].every(Array.isArray);
  if (!Array.isArray(raw) || !raw.every(ok)) throw new BackupFormatError();
  return { backup: raw.length, current: (await storageRepo.getMyMoments()).length };
}

/** 核对上传的备份并给出预览。不改动任何现有数据；不合格的备份当场删掉 */
export async function inspectBackup(id: string): Promise<BackupPreview> {
  const root = workPath(id, 'files');
  return storageRepo.withLock(`backup-upload:${id}`, async () => {
    if (!(await exists(workPath(id, 'upload.tar.gz')))) throw new BackupError('这次恢复已失效，请重新选择备份文件', 404);
    try {
      await fs.rm(root, { recursive: true, force: true });
      const { createdAt, includesMedia, units } = await extractAndVerify(id);
      const items = async (kind: UnitKind) => {
        const out: PreviewItem[] = [];
        for (const u of units) if (u.kind === kind) out.push(await previewItem(u, root));
        return out;
      };
      const personas = await items('persona');
      const groups = await items('group');

      const media = { added: 0, replaced: 0 };
      const same: string[] = [];
      for (const u of units) {
        if (u.kind !== 'media') continue;
        const current = await fs.readFile(unitPath(u)).catch(() => null);
        if (current && sha256(current) === sha256(await fs.readFile(path.join(root, unitEntry(u))))) same.push(u.id);
        else media[current ? 'replaced' : 'added'] += 1;
      }
      const settings = await stagedSettings(root);
      const moments = await stagedMoments(root);
      await fs.writeFile(workPath(id, 'ready.json'), JSON.stringify({ units, same }), { mode: 0o600 });
      await fs.rm(workPath(id, 'upload.tar.gz'));
      const merged = settings && { ...(await storageRepo.getSettings()), ...settings.patch };
      return {
        id,
        createdAt,
        includesMedia,
        personas,
        groups,
        moments,
        media,
        settings: settings && merged && { llmBaseUrl: merged.llmBaseUrl, llmModel: merged.llmModel, clearsKey: settings.clearsKey },
      };
    } catch (err) {
      await fs.rm(workPath(id), { recursive: true, force: true });
      const code = (err as NodeJS.ErrnoException)?.code ?? '';
      // 压缩包损坏 / 重名文件：都算备份有问题；磁盘满等本机问题照实往外抛
      if (err instanceof BackupFormatError) throw new BackupError(err.message);
      if (code.startsWith('Z_') || code === 'EEXIST' || code === 'ENOTDIR' || code === 'EISDIR') {
        throw new BackupError('备份文件损坏或不完整');
      }
      throw err;
    }
  });
}

export async function cancelRestore(id: string): Promise<void> {
  await fs.rm(workPath(id), { recursive: true, force: true });
}

// ---------------- 替换与撤回 ----------------

interface RollbackPlan {
  /** restore：恢复备份前的数据；undo：撤回恢复前的数据 */
  reason: 'restore' | 'undo';
  units: Array<Unit & { existed: boolean }>;
}
export interface RollbackInfo {
  id: string;
  reason: RollbackPlan['reason'];
  personas: number;
  groups: number;
  media: number;
  deleteAt: number;
}

/** 移动文件或目录。exes 与 .data 可能挂在不同磁盘（Docker），改名不行就复制后删除 */
async function move(from: string, to: string): Promise<void> {
  await fs.mkdir(path.dirname(to), { recursive: true });
  try {
    await renameFile(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EXDEV') throw err;
    try {
      await fs.cp(from, to, { recursive: true, preserveTimestamps: true });
    } catch (copyErr) {
      await fs.rm(to, { recursive: true, force: true });
      throw copyErr;
    }
    await fs.rm(from, { recursive: true, force: true });
  }
}

/** 本机独有、不进备份的内容（原始语料、回收区里的聊天）跟着留下 */
async function carryLocalOnly(from: string, to: string): Promise<void> {
  for (const e of await readdir(from)) {
    if (!LOCAL_ONLY_RE.test(e.name) || (await exists(path.join(to, e.name)))) continue;
    await fs.cp(path.join(from, e.name), path.join(to, e.name), { recursive: true });
  }
}

/**
 * 把每个单元换成 source 里的版本（source 为 null 表示移走），旧的进新的回退区。
 * 清单先写好再动手：中途断电也能从回退区撤回。中途出错则把已经换过的全部换回去。
 */
async function swapUnits(ops: Array<{ unit: Unit; source: string | null }>, reason: RollbackPlan['reason']): Promise<string> {
  let ms = Date.now();
  while (await exists(path.join(rollbackRoot(), String(ms)))) ms += 1;
  const rollback = path.join(rollbackRoot(), String(ms));
  await fs.mkdir(rollback, { recursive: true, mode: 0o700 });
  const units = await Promise.all(ops.map(async ({ unit }) => ({ ...unit, existed: await exists(unitPath(unit)) })));
  await fs.writeFile(path.join(rollback, 'plan.json'), JSON.stringify({ reason, units } satisfies RollbackPlan), { mode: 0o600 });

  const undo: Array<() => Promise<void>> = [];
  try {
    for (const { unit, source } of ops) {
      const target = unitPath(unit);
      const saved = path.join(rollback, unitEntry(unit));
      await exclusive(unit, async () => {
        const had = await exists(target);
        if (had && source && (unit.kind === 'persona' || unit.kind === 'group')) await carryLocalOnly(target, source);
        if (had) {
          await move(target, saved);
          undo.push(() => exclusive(unit, () => move(saved, target)));
        }
        if (source) {
          await move(source, target);
          undo.push(() => exclusive(unit, () => move(target, source)));
        }
        if (unit.kind === 'media') await fs.rm(thumbnailPathFor(GENERATED_MEDIA_DIR, unit.id), { force: true });
      });
    }
  } catch (err) {
    for (const step of undo.reverse()) await step();
    // 全部换回去之后回退区里已经没有数据；上一步若失败会直接抛错，回退区保留
    await fs.rm(rollback, { recursive: true, force: true });
    throw err;
  }
  return String(ms);
}

function assertIdle(): void {
  if (hasAnyInflight()) throw new BackupError('还有聊天正在回复，等它说完再恢复', 409);
}

/** 正式恢复，返回回退编号。items 是要恢复的角色、群（exes/编号、groups/编号）和你发的朋友圈（my-moments.json），不传就是全部 */
export async function applyRestore(id: string, options: { settings: boolean; items?: string[] }): Promise<string> {
  const root = workPath(id, 'files');
  return storageRepo.withLock('backup-restore', async () => {
    assertIdle();
    const ready = (await readJson(workPath(id, 'ready.json'))) as { units: Unit[]; same: string[] } | undefined;
    if (!ready) throw new BackupError('这次恢复已失效，请重新选择备份文件', 404);
    const same = new Set(ready.same);
    const wanted = options.items && new Set(options.items);
    const units: Unit[] = [];
    for (const u of ready.units) {
      if (wanted && (u.kind === 'persona' || u.kind === 'group' || u.kind === 'moments') && !wanted.has(unitEntry(u))) continue;
      if (u.kind === 'settings' && !options.settings) continue;
      // 一模一样的图不用动；但预览之后被删掉的（比如自动清理）要补回来
      if (u.kind === 'media' && same.has(u.id) && (await exists(unitPath(u)))) continue;
      units.push(u);
    }
    if (units.length === 0) throw new BackupError('没有选中要恢复的内容');
    if (units.some((u) => u.kind === 'settings')) {
      const staged = await stagedSettings(root);
      const raw = await readJson(unitPath({ kind: 'settings', id: '' })).catch(() => undefined);
      const next = { ...(isRecord(raw) ? raw : {}), ...staged?.patch, ...(staged?.clearsKey ? { llmApiKey: '' } : {}) };
      await fs.writeFile(path.join(root, 'settings.json'), JSON.stringify(next, null, 2), { mode: 0o600 });
    }
    const rollbackId = await swapUnits(
      units.map((unit) => ({ unit, source: path.join(root, unitEntry(unit)) })),
      'restore'
    );
    await fs.rm(workPath(id), { recursive: true, force: true });
    return rollbackId;
  });
}

async function readPlan(id: string): Promise<RollbackPlan> {
  const plan = /^\d{13}$/.test(id) ? await readJson(path.join(rollbackRoot(), id, 'plan.json')) : undefined;
  if (!isRecord(plan)) throw new BackupError('这份旧数据已经不在了', 404);
  return plan as unknown as RollbackPlan;
}

/** 撤回一次恢复：旧数据换回来，当前这份同样移进回退区，所以撤回本身也能再撤回 */
export async function undoRestore(id: string): Promise<string> {
  return storageRepo.withLock('backup-restore', async () => {
    assertIdle();
    const plan = await readPlan(id);
    const dir = path.join(rollbackRoot(), id);
    const ops: Array<{ unit: Unit; source: string | null }> = [];
    for (const { existed, ...unit } of plan.units) {
      const saved = path.join(dir, unitEntry(unit));
      if (await exists(saved)) ops.push({ unit, source: saved });
      // 恢复时新加的：移走。原本有、回退区却没有的，说明当时还没换到它，不动
      else if (!existed) ops.push({ unit, source: null });
    }
    const next = await swapUnits(ops, 'undo');
    await fs.rm(dir, { recursive: true, force: true });
    return next;
  });
}

export async function listRollbacks(): Promise<RollbackInfo[]> {
  const out: RollbackInfo[] = [];
  for (const e of await readdir(rollbackRoot())) {
    const plan = await readPlan(e.name).catch(() => null);
    if (!plan) continue;
    const count = (kind: UnitKind) => plan.units.filter((u) => u.kind === kind).length;
    out.push({
      id: e.name,
      reason: plan.reason,
      personas: count('persona'),
      groups: count('group'),
      media: count('media'),
      deleteAt: Number(e.name) + ROLLBACK_RETENTION_MS,
    });
  }
  return out.sort((a, b) => b.id.localeCompare(a.id));
}

/** 备份前给个数：多少角色、群、图片 */
export async function getBackupSummary() {
  const names = await listMediaFiles();
  const sizes = await Promise.all(names.map((n) => fs.stat(path.join(GENERATED_MEDIA_DIR, n)).then((s) => s.size, () => 0)));
  return {
    personas: (await storageRepo.listPersonas()).length,
    groups: (await listUnits('group')).length,
    media: { count: names.length, bytes: sizes.reduce((a, b) => a + b, 0) },
  };
}

/** 定时执行：满 7 天的旧数据、放了一天没用的上传文件彻底删除 */
export async function purgeExpiredBackupData(nowMs = Date.now()): Promise<number> {
  let purged = 0;
  for (const e of await readdir(rollbackRoot())) {
    if (!/^\d{13}$/.test(e.name) || nowMs < Number(e.name) + ROLLBACK_RETENTION_MS) continue;
    await fs.rm(path.join(rollbackRoot(), e.name), { recursive: true, force: true });
    purged += 1;
  }
  for (const e of await readdir(backupWorkDir())) {
    const dir = path.join(backupWorkDir(), e.name);
    const stat = await fs.stat(dir).catch(() => null);
    if (stat && nowMs - stat.mtimeMs >= WORK_RETENTION_MS) await fs.rm(dir, { recursive: true, force: true });
  }
  return purged;
}
