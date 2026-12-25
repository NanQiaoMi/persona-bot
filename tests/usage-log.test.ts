import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/usage/route';
import { performDeepSearch } from '@/lib/grok/deep-search';
import { generatePersonaMedia } from '@/lib/grok/image-generator';
import { executeGrokChatTurn } from '@/lib/grok/stream-orchestrator';
import { chatCompletion, resolveLlmConfig } from '@/lib/llm/client';
import { runAutoEvolutionIfDue } from '@/lib/persona/evolution';
import { maybeAutoPublishMoment } from '@/lib/persona/moments';
import { refreshWorld } from '@/lib/persona/world-refresh';
import { parseSettingsFields } from '@/lib/storage/settings-patch';
import { resolveDataRoot, storageRepo } from '@/lib/storage/repository';
import { DEFAULT_BACKGROUND_LIMITS, estimateTokens, parseBackgroundLimits } from '@/lib/usage/types';
import { dayKey, meterCall, purgeOldUsage, readUsage, runInBackground } from '@/lib/usage/usage-log';

const dir = () => path.join(resolveDataRoot(), '.data', 'usage');
const rawLog = async () => {
  await readUsage(1); // 等排队的写完
  return existsSync(dir()) ? readdirSync(dir()).map((f) => readFileSync(path.join(dir(), f), 'utf-8')).join('') : '';
};
const entries = async () => (await rawLog()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const KEY = 'sk-very-secret-key';
const SECRET = '这句悄悄话不能进日志';
const llm = resolveLlmConfig({ llmBaseUrl: 'http://127.0.0.1:9999/v1', llmApiKey: KEY, llmModel: 'm1' });
const ask = (purpose: 'chat' | 'world' = 'chat', background = false) =>
  chatCompletion(llm, [{ role: 'user', content: SECRET }], { purpose, background });

let respond: () => Response = () => Response.json({ choices: [{ message: { content: SECRET } }] });
beforeEach(() => {
  rmSync(dir(), { recursive: true, force: true });
  respond = () => Response.json({ choices: [{ message: { content: SECRET } }] });
  vi.stubGlobal('fetch', vi.fn(async () => respond()));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('用量日志', () => {
  it('记下用途、模型、耗时、成败；网关给了用量就用，没给就估算', async () => {
    await ask();
    respond = () => Response.json({ choices: [{ message: { content: '好' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } });
    await ask('world', true);
    respond = () => new Response(SECRET, { status: 500 });
    await expect(ask()).rejects.toThrow('500');
    const [a, b, c] = await entries();
    expect(a).toMatchObject({ purpose: 'chat', kind: 'text', model: 'm1', status: 'ok', estimated: true, input: 10, output: 10 });
    expect(b).toMatchObject({ purpose: 'world', background: true, input: 12, output: 3 });
    expect(b.estimated).toBeUndefined();
    expect(c).toMatchObject({ status: 'fail' });
    expect(await readUsage(1)).toContainEqual(expect.objectContaining({ purpose: 'chat', calls: 2, failed: 1, textOk: 1, tokens: 20 }));
  });

  it('聊天、图片、搜索都记到；日志里没有正文、地址和密钥，只有约定的字段', async () => {
    await storageRepo.saveSettings({ llmApiKey: KEY, llmBaseUrl: 'http://127.0.0.1:9999/v1' });
    const slug = (await storageRepo.listPersonas()).find((p) => !p.isMaster)!.slug;
    respond = () =>
      new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: SECRET } }] })}\n\ndata: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    const messages = [{ role: 'user' as const, content: SECRET, timestamp: new Date().toISOString() }];
    await executeGrokChatTurn({ slug, messages, thinkMode: false, deepSearch: false });
    await executeGrokChatTurn({ slug, messages, thinkMode: false, deepSearch: false, skipPersistence: true });
    respond = () => new Response(SECRET, { status: 500 });
    await generatePersonaMedia({ purpose: 'photo', kind: 'photo', caption: SECRET, personaName: '阿紫', baseUrl: 'http://127.0.0.1:9999/v1', apiKey: KEY, imageModel: 'img' });
    await performDeepSearch(SECRET, { searchProvider: 'tavily', tavilyApiKey: KEY });
    const list = await entries();
    expect(list).toContainEqual(expect.objectContaining({ purpose: 'chat', input: 100, output: 5 }));
    expect(list).toContainEqual(expect.objectContaining({ purpose: 'group' }));
    expect(list).toContainEqual(expect.objectContaining({ purpose: 'photo', kind: 'image', status: 'fail' }));
    expect(list).toContainEqual(expect.objectContaining({ purpose: 'search', kind: 'search', model: 'tavily', status: 'fail' }));
    const allowed = new Set(['at', 'purpose', 'kind', 'model', 'ms', 'status', 'input', 'output', 'estimated', 'background']);
    expect(list.flatMap((e) => Object.keys(e)).filter((k) => !allowed.has(k))).toEqual([]);
    const raw = await rawLog();
    for (const leak of [SECRET, '悄悄话', KEY, '9999', slug]) expect(raw).not.toContain(leak);
  });

  it('主动停止不算失败；写不进日志也不影响调用', async () => {
    const abort = Object.assign(new Error('x'), { name: 'AbortError' });
    await expect(meterCall({ purpose: 'chat', kind: 'text', model: 'm' }, () => Promise.reject(abort))).rejects.toBe(abort);
    expect((await entries())[0].status).toBe('stopped');
    rmSync(dir(), { recursive: true, force: true });
    await writeFile(dir(), '占住目录名');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await ask()).toBe(SECRET);
    expect(await readUsage(1)).toEqual([]);
  });

  it('坏行跳过；超过 30 天的删掉，别的文件不动', async () => {
    await ask();
    await rawLog();
    await appendFile(path.join(dir(), `${dayKey(new Date())}.jsonl`), '{"at":"半行\nnull\n{"purpose":"toString"}\n');
    expect(await readUsage(1)).toHaveLength(1);
    await mkdir(dir(), { recursive: true });
    for (const f of ['2020-01-01.jsonl', 'notes.txt']) await writeFile(path.join(dir(), f), 'x');
    expect(await purgeOldUsage()).toBe(1);
    expect(readdirSync(dir()).sort()).toEqual([`${dayKey(new Date())}.jsonl`, 'notes.txt']);
  });

  it('接口按天数查；天数不对返回 400', async () => {
    await ask();
    const get = (q: string) => GET(new Request(`http://localhost/api/usage${q}`));
    expect((await (await get('?days=7')).json()).rows).toHaveLength(1);
    for (const q of ['?days=0', '?days=31', '?days=x']) expect((await get(q)).status).toBe(400);
  });

  it('所有直接请求模型、生图、搜索服务的文件都接了计量', () => {
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.ts$/.test(e.name) ? [path.join(d, e.name)] : []));
    const callers = ['src/lib', 'src/app/api'].flatMap(walk).filter((f) => {
      const src = readFileSync(f, 'utf-8');
      return /await fetch\(/.test(src) && /chat\/completions|images\/(generations|edits)|api\.tavily|serper\.dev|buildLlmHeaders\(/.test(src);
    });
    expect(callers.length).toBeGreaterThanOrEqual(5);
    expect(callers.filter((f) => !readFileSync(f, 'utf-8').includes('meterCall('))).toEqual([]);
  });
});

describe('后台开关与上限', () => {
  const only = (task: 'moments' | 'world' | 'memory', enabled: boolean, dailyMax = 0) => ({
    backgroundLimits: { ...DEFAULT_BACKGROUND_LIMITS, [task]: { enabled, dailyMax } },
  });

  it('关掉就不执行；到上限就停，同时开始也不超，失败的和你手动的不算', async () => {
    const run = (s: object) => runInBackground('world', s, () => ask('world', true));
    expect(await run(only('world', false))).toBeUndefined();
    expect(await run({})).toBe(SECRET);
    await ask('world');
    respond = () => new Response('', { status: 500 });
    await expect(run(only('world', true, 3))).rejects.toThrow();
    respond = () => Response.json({ choices: [{ message: { content: SECRET } }] });
    const results = await Promise.all([1, 2, 3, 4].map(() => run(only('world', true, 3))));
    expect(results.filter(Boolean)).toHaveLength(2);
    expect(await run(only('world', true, 3))).toBeUndefined();
  });

  it('关掉后：世界设定和记忆整理改用规则，朋友圈不自动发，都不调用模型', async () => {
    const off = { enabled: false, dailyMax: 0 };
    await storageRepo.saveSettings({ llmApiKey: KEY, llmBaseUrl: 'http://127.0.0.1:9999/v1', backgroundLimits: { moments: off, world: off, memory: off, photoNote: off } });
    const slug = (await storageRepo.listPersonas()).find((p) => !p.isMaster)!.slug;
    const now = Date.now();
    await storageRepo.saveConversation(slug, Array.from({ length: 20 }, (_, i) => ({
      id: `m${i}`, role: i % 2 ? ('assistant' as const) : ('user' as const), content: `我平时最爱吃辣火锅 ${i}`, timestamp: new Date(now + i).toISOString(),
    })));
    await refreshWorld({ slug, personaName: '阿紫', llm, force: true });
    await runAutoEvolutionIfDue(slug, { quietTurns: 1 });
    const before = (await storageRepo.getMoments(slug)).length;
    expect(await maybeAutoPublishMoment(slug, 'chat')).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect((await storageRepo.getPersona(slug))!.memoriesMd).toContain('辣火锅');
    expect((await storageRepo.getMoments(slug)).length).toBeGreaterThanOrEqual(before);
    await storageRepo.saveSettings({ backgroundLimits: DEFAULT_BACKGROUND_LIMITS });
    await refreshWorld({ slug, personaName: '阿紫', llm, force: true });
    expect(fetch).toHaveBeenCalled();
  });

  it('设置校验', () => {
    expect(parseBackgroundLimits(DEFAULT_BACKGROUND_LIMITS)).toEqual(DEFAULT_BACKGROUND_LIMITS);
    // 以前存下的设置没有后来新增的任务：照样能用，新任务按默认
    const off = { enabled: false, dailyMax: 0 };
    expect(parseBackgroundLimits({ moments: off, world: off, memory: off })).toEqual({ moments: off, world: off, memory: off, photoNote: DEFAULT_BACKGROUND_LIMITS.photoNote });
    expect(parseSettingsFields({ backgroundLimits: { moments: { enabled: true, dailyMax: -1 } } })).toHaveProperty('error');
    expect(estimateTokens('你好abcd')).toBe(3);
  });
});
