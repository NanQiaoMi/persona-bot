import fs from 'fs/promises';
import path from 'path';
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

async function listSegments(dir: string): Promise<string[]> {
  const names = await fs.readdir(path.join(dir, ARCHIVE_DIR)).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  return names.filter((n) => SEGMENT_RE.test(n)).sort();
}

/** 追加到归档。失败会抛错，调用方此时不能裁剪主文件 */
export async function appendToArchive(dir: string, messages: ConversationMessage[]): Promise<void> {
  if (messages.length === 0) return;
  const archive = path.join(dir, ARCHIVE_DIR);
  await fs.mkdir(archive, { recursive: true });
  const last = (await listSegments(dir)).at(-1);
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

export async function readArchive(dir: string): Promise<ConversationMessage[]> {
  const byKey = new Map<string, ConversationMessage>();
  for (const name of await listSegments(dir)) {
    const raw = await fs.readFile(path.join(dir, ARCHIVE_DIR, name), 'utf-8');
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

/** 归档 + 主文件，按时间先后；两边都有的以主文件为准 */
export function joinHistory(
  archived: ConversationMessage[],
  recent: ConversationMessage[]
): ConversationMessage[] {
  const inRecent = new Set(recent.map(messageKey));
  return [...archived.filter((m) => !inRecent.has(messageKey(m))), ...recent];
}

/** 清空聊天时一并删除归档，以及导入时换下来的旧记录 */
export async function removeArchive(dir: string): Promise<void> {
  const names = await fs.readdir(dir).catch(() => []);
  await Promise.all(
    names
      .filter((n) => n === ARCHIVE_DIR || n.startsWith(`${ARCHIVE_DIR}-replaced-`))
      .map((n) => fs.rm(path.join(dir, n), { recursive: true, force: true }))
  );
}

/** 导入别的聊天记录前，把现有的完整记录整份移到一旁，不直接覆盖掉 */
export async function setAsideHistory(dir: string, recent: ConversationMessage[]): Promise<void> {
  if (recent.length === 0 && (await listSegments(dir)).length === 0) return;
  await appendToArchive(dir, recent);
  await fs.rename(path.join(dir, ARCHIVE_DIR), path.join(dir, `${ARCHIVE_DIR}-replaced-${Date.now()}`));
}
