import fs from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/backup/restore/route';
import { AUTO_BACKUP_INTERVAL_MS as WEEK, autoBackupDir, listAutoBackups, runAutoBackupIfDue } from '@/lib/backup/auto-backup';
import { backupWorkDir } from '@/lib/backup/backup';
import { fs as nodeFs } from '@/lib/node-io';
import { parseSettingsFields } from '@/lib/storage/settings-patch';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';

const root = resolveDataRoot();
const API = 'http://127.0.0.1/api/backup/restore';
const exes = (...p: string[]) => path.join(root, 'exes', ...p);
const names = () => fs.readdir(autoBackupDir()).then((l) => l.sort(), () => [] as string[]);
const ids = async () => (await listAutoBackups()).map((b) => Number(b.id));
const say = (slug: string, content: string) =>
  storageRepo.appendMessages(slug, [{ id: content, role: 'user', content, timestamp: new Date().toISOString() }]);
const texts = async (slug: string) => (await storageRepo.getConversation(slug)).map((m) => m.content);
async function post(body: object) {
  const res = await POST(new Request(API, { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}

const run = (t: number) => runAutoBackupIfDue(() => t);
const T0 = Date.now();
let a = '';
let b = '';

beforeEach(async () => {
  vi.restoreAllMocks();
  delete (globalThis as Record<string, unknown>).__personabotAutoBackup;
  for (const p of [autoBackupDir(), backupWorkDir()]) await fs.rm(p, { recursive: true, force: true });
  await storageRepo.saveSettings({ autoBackup: true });
  [a, b] = (await storageRepo.listPersonas()).filter((p) => !p.isMaster).map((p) => p.slug);
  for (const slug of [a, b]) {
    for (const n of await fs.readdir(exes(slug))) if (n.includes('.corrupt-') || n === 'conversations.json') await fs.rm(exes(slug, n));
    await say(slug, `旧-${slug}`);
  }
});

describe('自动备份', () => {
  it('每周一份、留最近 3 份；同目录里别的文件不动', async () => {
    await fs.mkdir(autoBackupDir(), { recursive: true });
    await fs.writeFile(path.join(autoBackupDir(), 'personabot-backup-20260101.tar.gz'), '手动');
    expect(await run(T0)).toBe(String(T0));
    expect(await run(T0 + WEEK - 1)).toBeNull();
    for (const n of [1, 2, 3, 4]) await run(T0 + n * WEEK);
    expect(await ids()).toEqual([4, 3, 2].map((n) => T0 + n * WEEK));
    expect(await names()).toContain('personabot-backup-20260101.tar.gz');
    // Windows 没有这套文件权限
    if (process.platform !== 'win32') {
      expect((await fs.stat(path.join(autoBackupDir(), `personabot-auto-${T0 + 4 * WEEK}.tar.gz`))).mode & 0o777).toBe(0o600);
    }
    expect(await fs.readdir(backupWorkDir())).toEqual([]);
  });

  it('关掉就不做，已有的留着', async () => {
    await run(T0);
    await storageRepo.saveSettings({ autoBackup: false });
    expect(await run(T0 + 2 * WEEK)).toBeNull();
    expect(await ids()).toEqual([T0]);
    expect(parseSettingsFields({ autoBackup: false })).toEqual({ patch: { autoBackup: false } });
  });

  it('电脑时钟曾经调到未来，也不会从此不备份', async () => {
    await run(T0 + 52 * WEEK);
    expect(await run(T0)).toBe(String(T0));
  });

  it('上次中途退出留下的半份会清掉，不出现在列表里', async () => {
    await fs.mkdir(autoBackupDir(), { recursive: true });
    await fs.writeFile(path.join(autoBackupDir(), `${T0 - 5}.partial`), '半份');
    expect(await ids()).toEqual([]);
    await run(T0);
    expect(await names()).toEqual([`personabot-auto-${T0}.tar.gz`]);
  });

  it('磁盘满：不留半份、旧备份还在、设置里能看到原因、几小时后才重试', async () => {
    await run(T0);
    const real = nodeFs.writeFile;
    const spy = vi.spyOn(nodeFs, 'writeFile').mockImplementation(async (file, ...rest) => {
      if (!String(file).endsWith('.partial')) return real(file, ...rest);
      await real(file, '写了一半');
      throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    });
    await expect(run(T0 + WEEK)).rejects.toThrow('full');
    spy.mockRestore();
    expect(await names()).toEqual([`personabot-auto-${T0}.tar.gz`]);
    const { auto } = await (await GET()).json();
    expect(auto).toMatchObject({ error: expect.stringContaining('空间不足'), list: [{ id: String(T0) }] });
    expect(await run(T0 + WEEK + 60_000)).toBeNull();
    expect(await run(T0 + WEEK + 7 * 3600_000)).not.toBeNull();
    expect((await (await GET()).json()).auto.error).toBeNull();
  });

  it('备份时照样能聊天；同时触发只做一份', async () => {
    const [first, second] = await Promise.all([run(T0), run(T0 + 1), say(a, '备份中说的')]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(await texts(a)).toContain('备份中说的');
  });

  it('只恢复选中的角色，别的角色不动；能撤回；备份文件本身还在', async () => {
    const id = await run(T0);
    await say(a, '新-a');
    await say(b, '新-b');
    const { preview } = (await post({ action: 'inspect-auto', id })).body;
    expect(preview.includesMedia).toBe(false);
    expect((await post({ action: 'apply', id: preview.id, items: 'x' })).status).toBe(400);
    expect((await post({ action: 'apply', id: preview.id, items: [] })).body.error).toContain('没有选中');
    const { body } = await post({ action: 'apply', id: preview.id, items: [`exes/${a}`] });
    expect(await texts(a)).toEqual([`旧-${a}`]);
    expect(await texts(b)).toEqual([`旧-${b}`, '新-b']);
    expect((await post({ action: 'undo', id: body.rollbackId })).body.success).toBe(true);
    expect(await texts(a)).toEqual([`旧-${a}`, '新-a']);
    expect((await post({ action: 'inspect-auto', id })).body.success).toBe(true);
  });

  it('没被发现的损坏会先挪开并提示，不混进备份；损坏前那份不会被轮换挤掉', async () => {
    const intact = Number(await run(T0 - 4 * WEEK));
    await fs.writeFile(exes(a, 'conversations.json'), '[{"id":');
    // 用真实走动的时间：发现损坏的那一次，备份时间必须晚于发现时间
    const found = Number(await runAutoBackupIfDue());
    const damaged = await storageRepo.listDamagedFiles();
    expect(damaged).toContainEqual(expect.objectContaining({ label: '聊天记录' }));
    expect(found).toBeGreaterThanOrEqual(Date.parse(damaged[0].at));
    for (const n of [1, 2, 3]) await run(found + n * WEEK);
    expect(await ids()).toEqual([...[3, 2, 1].map((n) => found + n * WEEK), intact]);
    const { preview } = (await post({ action: 'inspect-auto', id: String(intact) })).body;
    await post({ action: 'apply', id: preview.id, items: [`exes/${a}`] });
    expect(await texts(a)).toEqual([`旧-${a}`]);
    expect(await storageRepo.listDamagedFiles()).toEqual([]);
  });

  it('可以手动删除；编号不对不会碰到别的文件', async () => {
    const id = await run(T0);
    expect((await post({ action: 'delete-auto', id: '../../settings.json' })).status).toBe(404);
    expect((await post({ action: 'inspect-auto', id: '1111111111111' })).status).toBe(404);
    expect(await fs.readdir(backupWorkDir())).toEqual([]);
    await post({ action: 'delete-auto', id });
    expect(await ids()).toEqual([]);
  });
});
