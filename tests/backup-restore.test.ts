import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as download } from '@/app/api/backup/route';
import { GET, POST, PUT } from '@/app/api/backup/restore/route';
import {
  type BackupPreview,
  MAX_CHUNK_BYTES,
  purgeExpiredBackupData,
  ROLLBACK_RETENTION_MS,
  type RollbackInfo,
  unitOfEntry,
} from '@/lib/backup/backup';
import { readTar, TAR_END, tarEntry } from '@/lib/backup/tar';
import { beginInflight, endInflight } from '@/lib/chat/inflight';
import { GENERATED_MEDIA_DIR } from '@/lib/grok/image-generator';
import { getMediaUsage } from '@/lib/media/media-cleanup';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage, MyMoment, PersonaRecord } from '@/lib/storage/types';

const root = resolveDataRoot();
const data = (...p: string[]) => path.join(root, '.data', ...p);
const exes = (...p: string[]) => path.join(root, 'exes', ...p);
const exists = (p: string) => fs.access(p).then(() => true, () => false);
const LIMITS = { maxFileBytes: 1e8, maxTotalBytes: 1e9, maxFiles: 1e5 };
const API = 'http://127.0.0.1/api/backup/restore';

const chat = (n: number, tag = '消息'): ConversationMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${tag}-${i}`,
    role: i % 2 ? ('assistant' as const) : ('user' as const),
    content: `${tag}${i}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
  }));

const myMoment = (content: string): MyMoment => ({
  id: content, content, visibleTo: ['lu-xi'], likes: [], comments: [], pending: [], createdAt: '2026-12-01T00:00:00.000Z',
});

let luXi: PersonaRecord;
let groupId = '';
const LONG_SLUG = '名字特别特别长的一个角色'.repeat(4);

async function wipe() {
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(data(), { recursive: true });
  await fs.mkdir(exes(), { recursive: true });
}

async function seed() {
  await wipe();
  await storageRepo.savePersona(structuredClone(luXi));
  await storageRepo.savePersona({ ...structuredClone(luXi), slug: LONG_SLUG, name: '长名字', isPreset: false });
  // 超过 200 条，一部分进归档
  // 其中归档里的一条是收藏
  await storageRepo.appendMessages('lu-xi', chat(260).map((m, i) => (i === 3 ? { ...m, favoritedAt: m.timestamp } : m)));
  await fs.writeFile(exes('lu-xi', 'corpus.json'), '{"raw":"原始语料-不外传"}');
  await storageRepo.appendMessages(LONG_SLUG, chat(3, '清空前'));
  await storageRepo.clearConversation(LONG_SLUG);
  await storageRepo.appendMessages(LONG_SLUG, chat(2, '新'));
  const group = await storageRepo.createGroup({ name: '周末群', memberSlugs: ['lu-xi', LONG_SLUG] });
  groupId = group.id;
  await storageRepo.appendGroupMessages(groupId, chat(5, '群'));
  await storageRepo.saveSettings({
    llmApiKey: 'sk-very-secret',
    tavilyApiKey: 'tvly-secret',
    llmBaseUrl: 'http://127.0.0.1:8000/v1',
    llmModel: 'model-a',
  });
  await storageRepo.updateMyMoments(() => [myMoment('备份前发的')]);
  await fs.writeFile(data('access-code'), 'open-sesame');
  await fs.mkdir(GENERATED_MEDIA_DIR, { recursive: true });
  await fs.writeFile(path.join(GENERATED_MEDIA_DIR, 'pic-1.png'), Buffer.from([1, 2, 3, 0, 255]));
}

async function makeBackup(media = true): Promise<Buffer> {
  const res = await download(new Request(`http://127.0.0.1/api/backup?media=${media ? 1 : 0}`));
  return Buffer.from(await res.arrayBuffer());
}

async function entriesOf(backup: Buffer): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  const source = (async function* () {
    yield gunzipSync(backup);
  })();
  for await (const f of readTar(source, LIMITS)) out.set(f.name, f.data);
  return out;
}

const pack = (entries: Array<[string, Buffer]>) =>
  gzipSync(Buffer.concat([...entries.map(([n, d]) => tarEntry(n, d)), TAR_END]));

/** 改内容并把清单一起改对：模拟有人精心改过的备份 */
async function forge(backup: Buffer, edit: (files: Map<string, Buffer>) => void): Promise<Buffer> {
  const { createHash } = await import('node:crypto');
  const files = await entriesOf(backup);
  const manifest = JSON.parse(files.get('manifest.json')!.toString());
  files.delete('manifest.json');
  edit(files);
  manifest.files = [...files].map(([p, d]) => ({ path: p, size: d.length, sha256: createHash('sha256').update(d).digest('hex') }));
  return pack([...files, ['manifest.json', Buffer.from(JSON.stringify(manifest))]]);
}

async function upload(backup: Buffer, chunkSize = MAX_CHUNK_BYTES): Promise<string> {
  let id = '';
  for (let offset = 0; offset < backup.length; offset += chunkSize) {
    const res = await PUT(
      new Request(`${API}?offset=${offset}${id ? `&id=${id}` : ''}`, {
        method: 'PUT',
        body: new Uint8Array(backup.subarray(offset, offset + chunkSize)),
      })
    );
    const body = await res.json();
    expect(body.success, body.error).toBe(true);
    id = body.id;
  }
  return id;
}

async function post(body: object) {
  const res = await POST(new Request(API, { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}

async function inspect(backup: Buffer, chunkSize?: number): Promise<BackupPreview> {
  const { body } = await post({ action: 'inspect', id: await upload(backup, chunkSize) });
  expect(body.success, body.error).toBe(true);
  return body.preview;
}

async function restore(backup: Buffer, settings = true) {
  const preview = await inspect(backup);
  const { status, body } = await post({ action: 'apply', id: preview.id, settings });
  expect(body.success, `${status} ${body.error}`).toBe(true);
  return body.rollbackId as string;
}

/** 数据目录里全部文件与内容；不含恢复过程的临时区与回退区 */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (/^\.data\/(backup-work|restore-rollback)/.test(rel)) continue;
      if (e.isDirectory()) await walk(full);
      else out[rel] = (await fs.readFile(full)).toString('base64');
    }
  };
  await walk(root);
  return out;
}

const rollbacks = async () => ((await (await GET()).json()).rollbacks as RollbackInfo[]);

beforeAll(async () => {
  luXi = (await storageRepo.getPersona('lu-xi'))!;
});
beforeEach(seed);
afterEach(() => vi.restoreAllMocks());

describe('备份内容', () => {
  it('不含密钥、口令、原始语料和已清空的聊天；其余文件都在', async () => {
    const files = await entriesOf(await makeBackup());
    const all = Buffer.concat([...files.values()]).toString('utf-8');
    for (const secret of ['sk-very-secret', 'tvly-secret', 'open-sesame', '原始语料-不外传', '清空前0', 'ApiKey']) {
      expect(all, secret).not.toContain(secret);
    }
    expect(files.has('media/pic-1.png')).toBe(true);
    expect(files.has('exes/lu-xi/history/seg-000001.jsonl')).toBe(true);
    expect(files.has(`exes/${LONG_SLUG}/meta.json`)).toBe(true);
    expect(files.has(`groups/${groupId}/group.json`)).toBe(true);
    expect((await entriesOf(await makeBackup(false))).has('media/pic-1.png')).toBe(false);
  });

  it('地址里写了账号口令也不会带出去；不合规的旧设置项不影响恢复', async () => {
    await storageRepo.saveSettings({ llmBaseUrl: 'http://me:pw-secret@127.0.0.1:8000/v1?key=q-secret', theme: 'neon' as never });
    const text = (await entriesOf(await makeBackup())).get('settings.json')!.toString();
    expect(text).not.toMatch(/pw-secret|q-secret|neon/);
    await inspect(await makeBackup());
  });

  it('中途读取失败时下载会断开，不给出看似完整的备份', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(storageRepo, 'getSettings').mockRejectedValue(new Error('disk'));
    await expect(makeBackup()).rejects.toThrow();
  });
});

describe('恢复', () => {
  it('在空目录恢复后，与备份前逐个文件一致（除本来就不进备份的）', async () => {
    const before = await snapshot();
    const backup = await makeBackup();
    await wipe();
    const preview = await inspect(backup, 1000);
    expect(preview.personas.find((p) => p.id === 'lu-xi')).toMatchObject({ backupMessages: 260 });
    expect(preview.groups).toEqual([
      { id: groupId, name: '周末群', replaces: false, backupMessages: 5, currentMessages: 0 },
    ]);
    expect((await post({ action: 'apply', id: preview.id, settings: true })).body.success).toBe(true);

    const after = await snapshot();
    const notInBackup = Object.keys(before).filter((f) => !(f in after));
    expect(notInBackup.every((f) => /corpus\.json|history-cleared-|access-code/.test(f)), notInBackup.join()).toBe(true);
    for (const [file, content] of Object.entries(after)) {
      if (file.endsWith('settings.json')) continue;
      expect(content === before[file], file).toBe(true);
    }
    expect((await storageRepo.getFullConversation('lu-xi')).map((m) => m.content)).toEqual(chat(260).map((m) => m.content));
    expect((await storageRepo.getFullConversation('lu-xi')).filter((m) => m.favoritedAt).map((m) => m.id)).toEqual(['消息-3']);
    expect(await storageRepo.getSettings()).toMatchObject({ llmModel: 'model-a', llmApiKey: '' });
  });

  it('你发的朋友圈：没勾选就不动，勾选才替换，还能撤回；内容不对的不收', async () => {
    const backup = await makeBackup();
    await storageRepo.updateMyMoments((posts) => [myMoment('备份后发的'), ...posts]);
    const contents = async () => (await storageRepo.getMyMoments()).map((p) => p.content);
    const first = await inspect(backup);
    expect(first.moments).toEqual({ backup: 1, current: 2 });
    await post({ action: 'apply', id: first.id, settings: false, items: ['exes/lu-xi'] });
    expect(await contents()).toEqual(['备份后发的', '备份前发的']);
    const { body } = await post({ action: 'apply', id: (await inspect(backup)).id, settings: false, items: ['my-moments.json'] });
    expect(await contents()).toEqual(['备份前发的']);
    expect((await post({ action: 'undo', id: body.rollbackId })).body.success).toBe(true);
    expect(await contents()).toEqual(['备份后发的', '备份前发的']);

    const bad = await forge(backup, (files) => void files.set('my-moments.json', Buffer.from('[{"id":1}]')));
    expect((await post({ action: 'inspect', id: await upload(bad) })).body.success).toBe(false);
  });

  it('替换已有数据后可以撤回，撤回后还能再换回来；备份之外的角色不受影响', async () => {
    const backup = await makeBackup();
    await storageRepo.appendMessages('lu-xi', chat(4, '备份之后'));
    await storageRepo.savePersona({ ...structuredClone(luXi), slug: 'later', name: '后来的', isPreset: false });
    await storageRepo.deletePersona(LONG_SLUG);
    await fs.rm(path.join(GENERATED_MEDIA_DIR, 'pic-1.png'));
    const before = await snapshot();

    const first = await restore(backup);
    const restored = await snapshot();
    expect(await storageRepo.getFullConversation('lu-xi')).toHaveLength(260);
    expect(await storageRepo.getPersona('later')).not.toBeNull();
    expect(await storageRepo.getPersona(LONG_SLUG)).not.toBeNull();
    // 只在本机的原始语料跟着留下
    expect(await exists(exes('lu-xi', 'corpus.json'))).toBe(true);

    const undo = await post({ action: 'undo', id: first });
    expect(undo.body.success, undo.body.error).toBe(true);
    expect(await snapshot()).toEqual(before);
    expect((await rollbacks()).map((r) => [r.id, r.reason])).toEqual([[undo.body.rollbackId, 'undo']]);

    expect((await post({ action: 'undo', id: undo.body.rollbackId })).body.success).toBe(true);
    expect(await snapshot()).toEqual(restored);
  });

  it('中途出错时，已经换过的全部换回去', async () => {
    const backup = await makeBackup();
    await storageRepo.appendMessages('lu-xi', chat(4, '备份之后'));
    const before = await snapshot();
    const preview = await inspect(backup);
    const rename = fs.rename.bind(fs);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === data('groups', groupId) && String(from).includes('backup-work')) {
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      }
      return rename(from, to);
    });
    expect((await post({ action: 'apply', id: preview.id, settings: true })).status).toBe(500);
    vi.restoreAllMocks();
    expect(await snapshot()).toEqual(before);
    expect(await rollbacks()).toEqual([]);
  });

  it('exes 与 .data 不在同一块盘时改用复制，结果一样', async () => {
    const backup = await makeBackup();
    await storageRepo.appendMessages('lu-xi', chat(4, '备份之后'));
    const preview = await inspect(backup);
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      const inExes = (p: unknown) => String(p).startsWith(exes());
      if (inExes(from) !== inExes(to)) throw Object.assign(new Error('xdev'), { code: 'EXDEV' });
      return rename(from, to);
    });
    expect((await post({ action: 'apply', id: preview.id, settings: false })).body.success).toBe(true);
    expect(await storageRepo.getFullConversation('lu-xi')).toHaveLength(260);
  });

  it('相同的图不重复写；预览之后才被删掉的图仍会补回来', async () => {
    const backup = await makeBackup();
    const pic = path.join(GENERATED_MEDIA_DIR, 'pic-1.png');
    await restore(backup);
    expect((await rollbacks())[0].media).toBe(0);

    const preview = await inspect(backup);
    expect(preview.media).toEqual({ added: 0, replaced: 0 });
    await fs.rm(pic);
    expect((await post({ action: 'apply', id: preview.id })).body.success).toBe(true);
    expect(await exists(pic)).toBe(true);
  });

  it('有聊天正在回复时不恢复', async () => {
    const preview = await inspect(await makeBackup());
    const token = beginInflight('chat:lu-xi', '鹿汐');
    try {
      expect((await post({ action: 'apply', id: preview.id })).status).toBe(409);
    } finally {
      endInflight('chat:lu-xi', token);
    }
    expect((await post({ action: 'apply', id: preview.id })).body.success).toBe(true);
    // 同一份不能重复恢复
    expect((await post({ action: 'apply', id: preview.id })).status).toBe(404);
  });
});

describe('设置与密钥', () => {
  it('地址没变时保留现有 Key；地址变了就清掉，撤回后 Key 还在', async () => {
    const backup = await makeBackup();
    await storageRepo.saveSettings({ llmModel: 'model-b', llmBaseUrl: 'http://127.0.0.1:8000/v1/' });
    expect((await inspect(backup)).settings?.clearsKey).toBe(false);
    await restore(backup);
    expect(await storageRepo.getSettings()).toMatchObject({ llmModel: 'model-a', llmApiKey: 'sk-very-secret' });

    await storageRepo.saveSettings({ llmBaseUrl: 'https://api.example.com/v1' });
    expect((await inspect(backup)).settings?.clearsKey).toBe(true);
    const id = await restore(backup);
    expect((await storageRepo.getSettings()).llmApiKey).toBe('');
    await post({ action: 'undo', id });
    expect(await storageRepo.getSettings()).toMatchObject({ llmApiKey: 'sk-very-secret', llmBaseUrl: 'https://api.example.com/v1' });
  });

  it('没勾选恢复设置时，设置原样不动；备份里夹带的 Key 不会写进来', async () => {
    const backup = await forge(await makeBackup(), (files) => {
      const s = JSON.parse(files.get('settings.json')!.toString());
      files.set('settings.json', Buffer.from(JSON.stringify({ ...s, llmModel: 'model-x', llmApiKey: 'sk-planted' })));
    });
    await restore(backup, false);
    expect(await storageRepo.getSettings()).toMatchObject({ llmModel: 'model-a', llmApiKey: 'sk-very-secret' });
    await restore(backup, true);
    expect(await storageRepo.getSettings()).toMatchObject({ llmModel: 'model-x', llmApiKey: 'sk-very-secret' });
  });
});

describe('损坏或被改过的备份', () => {
  async function rejects(backup: Buffer) {
    const before = await snapshot();
    const { status, body } = await post({ action: 'inspect', id: await upload(backup) });
    expect(status, JSON.stringify(body)).toBe(400);
    expect(body.error).toBeTruthy();
    expect(await snapshot()).toEqual(before);
    expect(await fs.readdir(data('backup-work'))).toEqual([]);
  }

  it('截断、改动字节、不是备份的文件都被拒绝，不写入任何数据', async () => {
    const good = await makeBackup();
    await rejects(good.subarray(0, Math.floor(good.length / 2)));
    const flipped = Buffer.from(good);
    flipped[Math.floor(good.length / 2)] ^= 0xff;
    await rejects(flipped);
    await rejects(Buffer.from('hello, not a backup'));
    await rejects(pack([['settings.json', Buffer.from('{}')]]));
  });

  it('内容与清单对不上、清单漏列、重名文件都被拒绝', async () => {
    const files = [...(await entriesOf(await makeBackup()))];
    const swapped = files.map(([n, d]): [string, Buffer] => [n, n.endsWith('persona.md') ? Buffer.from('改过') : d]);
    await rejects(pack(swapped));
    await rejects(pack([['exes/lu-xi/extra.json', Buffer.from('{}')], ...files]));
    await rejects(pack([files[0], ...files]));
    await rejects(pack(files.slice(0, -1)));
  });

  it.each([
    '../evil.json',
    'exes/../../evil.json',
    'exes/lu-xi/../../evil.json',
    '/etc/evil.json',
    'exes/lu-xi/.hidden.json',
    'exes/lu-xi/run.sh',
    'exes/lu-xi/corpus.json',
    'exes/lu-xi/history-cleared-1700000000000/seg-000001.jsonl',
    'exes/LU-XI/meta.json',
    'media/../settings.json',
    'media/a.svg',
    'access-code',
    'exes\\lu-xi\\meta.json',
  ])('清单也改对了的恶意文件名 %s 仍被拒绝', async (name) => {
    expect(unitOfEntry(name)).toBeNull();
    await rejects(await forge(await makeBackup(), (f) => f.set(name, Buffer.from('{}'))));
  });

  it('软链接、角色信息与目录对不上、聊天不是列表、设置地址不合法都被拒绝', async () => {
    const good = await makeBackup();
    const link = tarEntry('exes/lu-xi/meta.json', Buffer.alloc(0));
    link[156] = '2'.charCodeAt(0);
    link.write('        ', 148);
    const sum = link.subarray(0, 512).reduce((a, b) => a + b, 0);
    link.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    await rejects(gzipSync(Buffer.concat([link, TAR_END])));
    await rejects(await forge(good, (f) => f.set('exes/lu-xi/meta.json', Buffer.from('{"slug":"other","name":"x"}'))));
    await rejects(await forge(good, (f) => f.set('exes/lu-xi/conversations.json', Buffer.from('{"a":1}'))));
    await rejects(await forge(good, (f) => f.set('settings.json', Buffer.from('{"llmBaseUrl":"http://169.254.169.254/"}'))));
  });
});

describe('上传与清理', () => {
  it('编号不合法、顺序不对、分块过大都被拒绝', async () => {
    const put = async (query: string, size = 3) =>
      (await PUT(new Request(`${API}?${query}`, { method: 'PUT', body: new Uint8Array(size) }))).status;
    expect(await put('offset=0&id=../../exes')).toBe(404);
    expect(await put('offset=0&id=00000000-0000-0000-0000-000000000000')).toBe(404);
    expect(await put('offset=5')).toBe(409);
    expect(await put('offset=0', MAX_CHUNK_BYTES + 1)).toBe(413);
    expect((await post({ action: 'undo', id: '../..' })).status).toBe(404);
    expect((await post({ action: 'cancel', id: '..' })).status).toBe(404);
  });

  it('旧数据满 7 天彻底删除，没满的留着；放了一天的上传文件也删掉', async () => {
    const id = await restore(await makeBackup());
    const pending = await upload(await makeBackup());
    expect(await purgeExpiredBackupData(Number(id) + ROLLBACK_RETENTION_MS - 1000)).toBe(0);
    expect(await exists(data('backup-work', pending))).toBe(false);
    expect(await rollbacks()).toHaveLength(1);
    expect(await purgeExpiredBackupData(Number(id) + ROLLBACK_RETENTION_MS)).toBe(1);
    expect(await rollbacks()).toEqual([]);
  });

  it('回退区里的聊天还用着的图，不会被当成没用的清理掉', async () => {
    const backup = await makeBackup();
    await storageRepo.appendMessages('lu-xi', [{ ...chat(1, '带图')[0], imageUrl: '/api/media/only-old.png' }]);
    const file = path.join(GENERATED_MEDIA_DIR, 'only-old.png');
    await fs.writeFile(file, 'img');
    await fs.utimes(file, new Date(0), new Date(0));
    await restore(backup);
    expect((await getMediaUsage()).candidates.map((c) => c.name)).not.toContain('only-old.png');
  });
});
