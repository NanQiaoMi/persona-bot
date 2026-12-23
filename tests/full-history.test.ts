import fs from 'fs/promises';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findReferencedMedia } from '@/lib/media/media-cleanup';
import { appendToArchive, readArchive } from '@/lib/storage/history-archive';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

const SLUG = 'chen-ye';
const dir = () => path.join(resolveDataRoot(), 'exes', SLUG);
const history = () => path.join(dir(), 'history');
const msg = (i: number, extra: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${i}`,
  role: i % 2 ? 'assistant' : 'user',
  content: `第${i}条`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
  ...extra,
});
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => msg(from + k));
const idsOf = (list: ConversationMessage[]) => list.map((m) => m.id);
const fullIds = async () => idsOf(await storageRepo.getFullConversation(SLUG));

beforeEach(async () => {
  await storageRepo.listPersonas();
  await storageRepo.saveConversation(SLUG, []);
});
afterEach(() => vi.restoreAllMocks());

describe('完整聊天记录', { timeout: 30_000 }, () => {
  it('分批写入 1000 条：主文件只留 200 条，合起来不少、不重、顺序不变', async () => {
    for (let i = 0; i < 1000; i += 7) await storageRepo.appendMessages(SLUG, range(i, Math.min(1000, i + 7)));
    expect(await storageRepo.getConversation(SLUG, 0)).toHaveLength(200);
    expect(await fullIds()).toEqual(idsOf(range(0, 1000)));
  });

  it('并发写入也不丢', async () => {
    await storageRepo.saveConversation(SLUG, range(0, 195));
    await Promise.all(range(195, 260).map((m) => storageRepo.appendMessages(SLUG, [m])));
    expect((await fullIds()).sort()).toEqual(idsOf(range(0, 260)).sort());
  });

  it('旧数据：已经存满 200 条的老文件，下一次写入时自动开始归档', async () => {
    await fs.writeFile(path.join(dir(), 'conversations.json'), JSON.stringify(range(0, 200)));
    await storageRepo.appendMessages(SLUG, [msg(200)]);
    expect(await fullIds()).toEqual(idsOf(range(0, 201)));
  });

  it('归档写不进去：主文件一条不裁，恢复后自动补上', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await storageRepo.saveConversation(SLUG, range(0, 200));
    await fs.writeFile(history(), '占住目录名，让归档失败');
    await storageRepo.appendMessages(SLUG, range(200, 210));
    expect(await storageRepo.getConversation(SLUG, 0)).toHaveLength(210);
    await fs.rm(history());
    await storageRepo.appendMessages(SLUG, [msg(210)]);
    expect(await storageRepo.getConversation(SLUG, 0)).toHaveLength(200);
    expect(await fullIds()).toEqual(idsOf(range(0, 211)));
  });

  it('归档后、裁剪前崩溃：重写一遍也不会重复', async () => {
    await storageRepo.saveConversation(SLUG, range(0, 200));
    await appendToArchive(dir(), range(0, 5));
    expect(await fullIds()).toEqual(idsOf(range(0, 200)));
    await storageRepo.appendMessages(SLUG, range(200, 205));
    expect(await fullIds()).toEqual(idsOf(range(0, 205)));
  });

  it('归档最后一行写了一半：只跳过坏行，之后的照常保存', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await appendToArchive(dir(), range(0, 2));
    const [seg] = await fs.readdir(history());
    await fs.appendFile(path.join(history(), seg), '{"id":"half');
    await appendToArchive(dir(), range(2, 4));
    expect(idsOf(await readArchive(dir()))).toEqual(['m0', 'm1', 'm2', 'm3']);
  });

  it('归档超过 1MB 换新的一段，读出来顺序不变', async () => {
    const big = 'x'.repeat(300_000);
    for (let i = 0; i < 6; i += 1) await appendToArchive(dir(), [msg(i, { content: big })]);
    expect((await fs.readdir(history())).length).toBeGreaterThan(1);
    expect(idsOf(await readArchive(dir()))).toEqual(idsOf(range(0, 6)));
  });

  it('已归档的消息仍能找到并修改（图片晚到时回写），位置不变', async () => {
    await storageRepo.saveConversation(SLUG, range(0, 210));
    await storageRepo.updateConversationMessage(SLUG, 'm3', (m) => ({ ...m, content: '改过' }));
    expect((await storageRepo.findConversationMessage(SLUG, 'm3'))?.content).toBe('改过');
    expect(await fullIds()).toEqual(idsOf(range(0, 210)));
    expect(await storageRepo.updateConversationMessage(SLUG, 'none', (m) => m)).toBeNull();
  });

  it('只被归档消息用到的图片，仍算在用，不会被清理', async () => {
    const name = 'photo_1_archived.png';
    await fs.mkdir(path.join(resolveDataRoot(), '.data'), { recursive: true });
    await storageRepo.saveConversation(SLUG, [msg(0, { imageUrl: `/api/media/${name}` }), ...range(1, 210)]);
    expect(await fs.readFile(path.join(dir(), 'conversations.json'), 'utf-8')).not.toContain(name);
    expect(await findReferencedMedia([name, 'photo_2_unused.png'])).toEqual(new Set([name]));
  });

  it('清空聊天：归档一起删掉', async () => {
    await storageRepo.saveConversation(SLUG, range(0, 210));
    await storageRepo.saveConversation(SLUG, []);
    expect(await fullIds()).toEqual([]);
    expect((await fs.readdir(dir())).filter((n) => n.startsWith('history'))).toEqual([]);
  });

  it('灵魂包：导出完整记录；导入时原有记录整份移开保留，不混进来', async () => {
    await storageRepo.saveConversation(SLUG, range(0, 450));
    const bundle = await storageRepo.exportSoulBundle(SLUG);
    expect(bundle!.conversations).toHaveLength(450);
    expect(bundle!.omittedOlderMessages).toBeUndefined();

    await storageRepo.saveConversation(SLUG, []);
    await storageRepo.saveConversation(SLUG, range(1000, 1250));
    await storageRepo.importSoulBundle(SLUG, bundle!);
    expect(await fullIds()).toEqual(idsOf(range(0, 450)));
    const aside = (await fs.readdir(dir())).filter((n) => n.startsWith('history-replaced-'));
    expect(aside).toHaveLength(1);
    const kept = await fs.readFile(path.join(dir(), aside[0], 'seg-000001.jsonl'), 'utf-8');
    expect(kept.trim().split('\n')).toHaveLength(250);
  });

  it('聊天太大：导出包仍能导回，并写明少了多少条', async () => {
    const big = 'x'.repeat(1_000_000);
    await storageRepo.saveConversation(SLUG, range(0, 30).map((m) => ({ ...m, content: big })));
    const bundle = await storageRepo.exportSoulBundle(SLUG);
    expect(bundle!.conversations.at(-1)?.id).toBe('m29');
    expect(bundle!.conversations.length + bundle!.omittedOlderMessages!).toBe(30);
    expect(Buffer.byteLength(JSON.stringify(bundle, null, 2))).toBeLessThan(25 * 1024 * 1024);
  });

  it('群聊：超过 300 条同样归档，清空和解散时一起删除', async () => {
    const group = await storageRepo.createGroup({ name: '测试群', memberSlugs: [SLUG, 'lu-xi'] });
    for (let i = 0; i < 700; i += 50) await storageRepo.appendGroupMessages(group.id, range(i, i + 50));
    expect(await storageRepo.getGroupConversation(group.id, 0)).toHaveLength(300);
    expect(idsOf(await storageRepo.getFullGroupConversation(group.id))).toEqual(idsOf(range(0, 700)));
    await storageRepo.updateGroupMessage(group.id, 'm3', (m) => ({ ...m, content: '改过' }));
    expect((await storageRepo.findGroupMessage(group.id, 'm3'))?.content).toBe('改过');
    await storageRepo.saveGroupConversation(group.id, []);
    expect(await storageRepo.getFullGroupConversation(group.id)).toEqual([]);
  });
});
