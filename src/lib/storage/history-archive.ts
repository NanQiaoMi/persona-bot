import crypto from 'crypto';
import { fs, path, renameFile } from '@/lib/node-io';
import { EMBEDDED_IMAGE_MARK, externalizePhotos } from '@/lib/media/user-photo';
import type { ConversationMessage } from '@/lib/storage/types';

/**
 * 聊天归档：主文件 conversations.json 只放最近一段，挤出来的旧消息存到同目录 history/ 下。
 *
 * - 一行一条、只追加不改写：每次只写新增的几条，断电最多坏掉最后半行，不影响已有内容。
 * - 按写入顺序分段（seg-000001.jsonl……），不按时间戳分：补发的主动消息时间可能靠前，顺序以存档为准。
 * - 同一条消息出现多次时，位置取第一次、内容取最后一次：中途崩溃后重写不会重复，修改旧消息只需追加新版本。
 *
 * 图片清理是在角色 / 群目录里全文搜文件名，归档放在这里会自动算作引用。
 */
const ARCHIVE_DIR = 'history';
const SEGMENT_RE = /^seg-(\d{6})\.jsonl$/;
const SEGMENT_MAX_BYTES = 1024 * 1024;

export function messageKey(m: ConversationMessage): string {
  return JSON.stringify([m.id || m.content, m.role, m.timestamp]);
}

async function listSegments(dir: string, folder = ARCHIVE_DIR): Promise<string[]> {
  const names = await fs.readdir(path.join(dir, folder)).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  return names.filter((n) => SEGMENT_RE.test(n)).sort();
}

/** 追加到归档。失败会抛错，调用方此时不能裁剪主文件 */
export async function appendToArchive(
  dir: string,
  messages: ConversationMessage[],
  folder = ARCHIVE_DIR
): Promise<void> {
  if (messages.length === 0) return;
  const archive = path.join(dir, folder);
  await fs.mkdir(archive, { recursive: true });
  const last = (await listSegments(dir, folder)).at(-1);
  let index = last ? Number(SEGMENT_RE.exec(last)![1]) : 1;
  if (last && (await fs.stat(path.join(archive, last))).size >= SEGMENT_MAX_BYTES) index += 1;

  const file = await fs.open(path.join(archive, `seg-${String(index).padStart(6, '0')}.jsonl`), 'a+');
  try {
    // 上次写到一半断电会留下半行：先换行，别把新消息接在坏行后面
    const { size } = await file.stat();
    let lead = '';
    if (size > 0) {
      const tail = Buffer.alloc(1);
      await file.read(tail, 0, 1, size - 1);
      if (tail[0] !== 0x0a) lead = '\n';
    }
    await file.appendFile(lead + messages.map((m) => `${JSON.stringify(m)}\n`).join(''), 'utf-8');
    // 主文件马上要裁掉这些消息，先确保归档真的落盘
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function readArchive(dir: string, folder = ARCHIVE_DIR): Promise<ConversationMessage[]> {
  const byKey = new Map<string, ConversationMessage>();
  for (const name of await listSegments(dir, folder)) {
    const raw = await fs.readFile(path.join(dir, folder, name), 'utf-8');
    let broken = 0;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line) as ConversationMessage;
        byKey.set(messageKey(msg), msg);
      } catch {
        broken += 1;
      }
    }
    if (broken > 0) console.warn(`[storage] 聊天归档 ${name} 有 ${broken} 行无法读取，已跳过`);
  }
  return [...byKey.values()];
}

/**
 * 把归档（含清空后回收区里、导入时换下来的）中整张嵌入的照片转存成文件，返回改了几个分段。
 * 只换含照片的那几行，其余内容（包括读不出来的坏行）一字不动；写成新文件再整个换上。
 */
export async function externalizeArchivedPhotos(dir: string): Promise<number> {
  let changed = 0;
  const visit = async (folder: string): Promise<void> => {
    for (const e of await fs.readdir(path.join(dir, folder), { withFileTypes: true }).catch(() => [])) {
      const rel = path.join(folder, e.name);
      if (e.isDirectory() && (folder || e.name.startsWith(ARCHIVE_DIR))) await visit(rel);
      if (!folder || !e.isFile() || !SEGMENT_RE.test(e.name)) continue;
      const file = path.join(dir, rel);
      const raw = await fs.readFile(file, 'utf-8');
      if (!raw.includes(EMBEDDED_IMAGE_MARK)) continue;
      const lines = raw.split('\n');
      let touched = false;
      for (let i = 0; i < lines.length; i += 1) {
        if (!lines[i].includes(EMBEDDED_IMAGE_MARK)) continue;
        try {
          const before = [JSON.parse(lines[i]) as ConversationMessage];
          const after = await externalizePhotos(before);
          if (after === before) continue;
          lines[i] = JSON.stringify(after[0]);
          touched = true;
        } catch {
          // 坏行原样留着
        }
      }
      if (!touched) continue;
      const tmp = `${file}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmp, lines.join('\n'), 'utf-8');
        await renameFile(tmp, file);
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
      changed += 1;
    }
  };
  await visit('');
  return changed;
}

/** 归档 + 主文件，按时间先后；两边都有的以主文件为准 */
export function joinHistory(
  archived: ConversationMessage[],
  recent: ConversationMessage[]
): ConversationMessage[] {
  const inRecent = new Set(recent.map(messageKey));
  return [...archived.filter((m) => !inRecent.has(messageKey(m))), ...recent];
}

/** 导入别的聊天记录前，把现有的完整记录整份移到一旁，不直接覆盖掉 */
export async function setAsideHistory(dir: string, recent: ConversationMessage[]): Promise<void> {
  if (recent.length === 0 && (await listSegments(dir)).length === 0) return;
  await appendToArchive(dir, recent);
  await renameFile(path.join(dir, ARCHIVE_DIR), path.join(dir, `${ARCHIVE_DIR}-replaced-${Date.now()}`));
}

/** 清空过的聊天在回收区保留多久，到期自动彻底删除（与图片回收一致） */
export const CLEARED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** 回收区目录名：history-cleared-清空时间（毫秒）。时间写在名字里，不需要另存清单 */
const CLEARED_RE = /^history-cleared-(\d{13})$/;
const EXTRA_FILE = 'extra.json';

export interface ClearedHistory {
  /** 清空时间（毫秒），也是编号 */
  id: string;
  count: number;
  /** 自动彻底删除的时间（毫秒） */
  deleteAt: number;
}

/** 列出 dir 里 history-replaced-*（导入时换下来的旧记录） */
async function listReplaced(dir: string): Promise<string[]> {
  return (await fs.readdir(dir).catch(() => [])).filter((n) => n.startsWith(`${ARCHIVE_DIR}-replaced-`));
}

/**
 * 清空聊天：完整记录整份移进回收区。extra 是需要一起找回的附带数据（对话摘要等）。
 * 调用方在这之后才清空主文件：中途断电最多是「没清干净」，不会丢消息。
 */
export async function moveToCleared(
  dir: string,
  recent: ConversationMessage[],
  extra?: unknown,
  nowMs = Date.now()
): Promise<string | null> {
  if (recent.length === 0 && (await listSegments(dir)).length === 0) return null;
  await appendToArchive(dir, recent);
  if (extra !== undefined) {
    await fs.writeFile(path.join(dir, ARCHIVE_DIR, EXTRA_FILE), JSON.stringify(extra), 'utf-8');
  }
  // 导入时换下来的旧记录也属于这个聊天，一起放进去，恢复时再放回来
  for (const name of await listReplaced(dir)) {
    await renameFile(path.join(dir, name), path.join(dir, ARCHIVE_DIR, name));
  }
  const taken = new Set(await listClearedIds(dir));
  let id = nowMs;
  while (taken.has(String(id))) id += 1;
  await renameFile(path.join(dir, ARCHIVE_DIR), path.join(dir, `${ARCHIVE_DIR}-cleared-${id}`));
  return String(id);
}

async function listClearedIds(dir: string): Promise<string[]> {
  const names = await fs.readdir(dir).catch(() => []);
  return names.flatMap((n) => CLEARED_RE.exec(n)?.[1] ?? []).sort();
}

export async function listCleared(dir: string, nowMs = Date.now()): Promise<ClearedHistory[]> {
  const live = (await listClearedIds(dir)).filter((id) => Number(id) + CLEARED_RETENTION_MS > nowMs);
  const items = await Promise.all(
    live.map(async (id) => ({
      id,
      count: (await readArchive(dir, `${ARCHIVE_DIR}-cleared-${id}`)).length,
      deleteAt: Number(id) + CLEARED_RETENTION_MS,
    }))
  );
  return items.reverse();
}

/**
 * 从回收区恢复，返回合并后的完整记录（恢复的在前，清空之后新聊的在后）；找不到时返回 null。
 * 调用方随后用返回值重写主文件；在那之前断电也不丢：新归档里已经有全部消息。
 */
export async function restoreCleared(
  dir: string,
  id: string,
  recent: ConversationMessage[]
): Promise<{ messages: ConversationMessage[]; extra: unknown } | null> {
  if (!(await listClearedIds(dir)).includes(id)) return null;
  const folder = `${ARCHIVE_DIR}-cleared-${id}`;
  await appendToArchive(dir, joinHistory(await readArchive(dir), recent), folder);
  const extra = await fs
    .readFile(path.join(dir, folder, EXTRA_FILE), 'utf-8')
    .then((raw) => JSON.parse(raw) as unknown)
    .catch(() => undefined);

  // 清空之后又攒出来的归档已经并进来了：先挪开，换好了再删
  const superseded = path.join(dir, `${ARCHIVE_DIR}-superseded`);
  await fs.rm(superseded, { recursive: true, force: true });
  await renameFile(path.join(dir, ARCHIVE_DIR), superseded).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
  });
  await renameFile(path.join(dir, folder), path.join(dir, ARCHIVE_DIR));
  await fs.rm(superseded, { recursive: true, force: true });

  await fs.rm(path.join(dir, ARCHIVE_DIR, EXTRA_FILE), { force: true });
  for (const name of await listReplaced(path.join(dir, ARCHIVE_DIR))) {
    await renameFile(path.join(dir, ARCHIVE_DIR, name), path.join(dir, name));
  }
  return { messages: await readArchive(dir), extra };
}

/** 彻底删除到期的，返回删掉几份 */
export async function purgeExpiredCleared(dir: string, nowMs = Date.now()): Promise<number> {
  const expired = (await listClearedIds(dir)).filter((id) => Number(id) + CLEARED_RETENTION_MS <= nowMs);
  for (const id of expired) {
    await fs.rm(path.join(dir, `${ARCHIVE_DIR}-cleared-${id}`), { recursive: true, force: true });
  }
  return expired.length;
}
