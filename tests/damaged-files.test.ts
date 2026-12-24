import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnifiedStorageRepository } from '@/lib/storage/repository';

const PRESET = 'lu-xi';
let root: string;
let exes: string;
let data: string;
const open = () => new UnifiedStorageRepository(exes, data);

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'personabot-damaged-'));
  exes = path.join(root, 'exes');
  data = path.join(root, 'data');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

describe('损坏的数据文件', () => {
  it('没有损坏时为空；损坏后说明是谁的什么、原文件在哪', async () => {
    const repo = open();
    const persona = await repo.getPersona(PRESET);
    expect(await repo.listDamagedFiles()).toEqual([]);

    await fs.writeFile(path.join(exes, PRESET, 'conversations.json'), '[{"id":"secret-text"');
    expect(await repo.getConversation(PRESET)).toEqual([]);

    const [item, ...rest] = await repo.listDamagedFiles();
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ owner: persona!.name, label: '聊天记录' });
    expect(item.file).toMatch(new RegExp(`^exes/${PRESET}/conversations\\.json\\.corrupt-`));
    expect(Math.abs(Date.now() - Date.parse(item.at))).toBeLessThan(60_000);
    expect(JSON.stringify(item)).not.toContain('secret-text');
    // 原文件确实还在
    expect(await fs.readFile(path.join(root, item.file), 'utf-8')).toContain('secret-text');
  });

  it('全局设置和群的损坏也列出来，资料坏掉的群用编号代替名字', async () => {
    const repo = open();
    await repo.getPersona(PRESET);
    await fs.mkdir(path.join(data, 'groups', 'g1'), { recursive: true });
    const stamp = Date.now();
    await fs.writeFile(path.join(data, `settings.json.corrupt-${stamp}-0a1b2c3d`), '{');
    await fs.writeFile(path.join(data, 'groups', 'g1', `group.json.corrupt-${stamp - 5000}-0a1b2c3d`), '{');
    const list = await repo.listDamagedFiles();
    expect(list.map((f) => [f.label, f.owner])).toEqual([
      ['设置', undefined],
      ['群资料', 'g1'],
    ]);
  });

  it('内置角色的资料文件损坏后重启，人设、记忆和纠偏不被出厂内容覆盖', async () => {
    const repo = open();
    const before = (await repo.getPersona(PRESET))!;
    await repo.savePersona({ ...before, memoriesMd: `${before.memoriesMd}\n- 一起去看过流星雨` });
    await repo.addCorrection(PRESET, {
      userInput: '在吗', botResponse: '您好', correction: '别用客服腔', category: 'style',
    });
    await fs.writeFile(path.join(exes, PRESET, 'meta.json'), '{ broken');
    await repo.getPersona(PRESET);

    const after = (await open().getPersona(PRESET))!;
    expect(after.name).toBe(before.name);
    expect(after.isPreset).toBe(true);
    expect(after.memoriesMd).toContain('一起去看过流星雨');
    expect(after.corrections.some((c) => c.correction.includes('客服腔'))).toBe(true);
  });
});
