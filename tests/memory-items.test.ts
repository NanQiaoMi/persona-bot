import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getAboutMe, PUT as putAboutMe } from '@/app/api/about-me/route';
import { POST } from '@/app/api/personas/[slug]/memories/route';
import { GET as getSettings, PUT as putSettings } from '@/app/api/settings/route';
import { executeGrokChatTurn } from '@/lib/grok/stream-orchestrator';
import { autoPersistTurnMemory } from '@/lib/persona/auto-memory';
import { consolidatePersonaEvolution } from '@/lib/persona/evolution';
import { applyMemoryAction, isForgotten, parseMemoryItems, type MemoryAction, type MemoryState } from '@/lib/persona/memory-items';
import { addMemoryWithRetention, AUTO_MEMORY_HEADING, memoryKey } from '@/lib/persona/memory-lifecycle';
import { BUILTIN_PRESETS } from '@/lib/persona/presets';
import { storageRepo } from '@/lib/storage/repository';

const OLD = [
  '# 共同记忆 — 阿紫',
  '',
  '## 1. 怎么认识的',
  '- **认识契机**：朋友聚会上',
  '  那天下着雨',
  '',
  '',
  '* 星号写的',
  '1. 编号写的',
  '---',
  AUTO_MEMORY_HEADING,
  '- [2026/12/24] 偏好习惯：喜欢喝冰美式\r',
  '- [2026/12/20] 工作：在杭州上班',
  '',
  '   ',
].join('\n');
const NOW = new Date('2026-12-24T08:00:00Z');
let n = 0;
const act = (s: MemoryState, a: MemoryAction) => applyMemoryAction(s, a, NOW, () => `f${(n += 1)}`);
const ok = (r: ReturnType<typeof act>) => {
  if ('error' in r) throw new Error(r.error);
  return r;
};
const state = (memoriesMd = OLD): MemoryState => ({ memoriesMd, stats: {}, forgotten: [] });

describe('逐条读写', () => {
  it('旧文件里每一条都认得，改、删一条时其余行一字不变', () => {
    for (const md of [OLD, ...BUILTIN_PRESETS.map((p) => p.memoriesMd)]) {
      const items = parseMemoryItems(md);
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        const lines = md.split('\n');
        const { line, raw } = item;
        expect(ok(act(state(md), { action: 'edit', line, raw, text: item.text })).memoriesMd).toBe(md);
        const others = lines.filter((_, i) => i !== line);
        const edited = ok(act(state(md), { action: 'edit', line, raw, text: '换个说法' })).memoriesMd.split('\n');
        expect(edited[line]).toContain('换个说法');
        expect(edited.filter((_, i) => i !== line)).toEqual(others);
        expect(ok(act(state(md), { action: 'delete', line, raw })).memoriesMd).toBe(others.join('\n'));
      }
    }
  });

  it('分出类别、日期和正文', () => {
    const items = parseMemoryItems(OLD);
    expect(items.map((i) => i.text)).toEqual([
      '**认识契机**：朋友聚会上', '那天下着雨', '星号写的', '编号写的', '偏好习惯：喜欢喝冰美式', '工作：在杭州上班',
    ]);
    expect(items[0].section).toBe('怎么认识的');
    expect(items[4]).toMatchObject({ label: '2026/12/24', section: '对话自动沉淀的长期记忆' });
  });

  it('行被挪动过仍找得到；内容变了就不动，免得改错', () => {
    const { line, raw } = parseMemoryItems(OLD)[5];
    expect(ok(act(state(`新行\n${OLD}`), { action: 'delete', line, raw })).memoriesMd).not.toContain('杭州');
    expect(act(state(OLD.replace('杭州', '上海')), { action: 'delete', line, raw })).toHaveProperty('error');
    expect(act(state('- 甲\n- 乙\n- 甲'), { action: 'delete', line: 1, raw: '- 甲' })).toHaveProperty('error');
    expect(act(state(), { action: 'edit', line, raw, text: ' # ' })).toHaveProperty('memoriesMd');
    expect(act(state(), { action: 'edit', line, raw, text: '  ' })).toHaveProperty('error');
  });

  it('删除可以放回原来的分类，重要标记也还在；修改时标记跟着走', () => {
    const { line, raw } = parseMemoryItems(OLD)[0];
    const pinned = ok(act(state(), { action: 'pin', line, raw }));
    const gone = ok(act(pinned, { action: 'delete', line, raw }));
    expect(gone.stats).toEqual({});
    const back = ok(act(gone, { action: 'restore', id: gone.forgotten[0].id }));
    expect(back.forgotten).toEqual([]);
    const item = parseMemoryItems(back.memoriesMd, back.stats).find((i) => i.raw === raw)!;
    expect(item).toMatchObject({ section: '怎么认识的', pinned: true });
    const edited = ok(act(back, { action: 'edit', line: item.line, raw, text: '在图书馆认识的' }));
    expect(parseMemoryItems(edited.memoriesMd, edited.stats).find((i) => i.pinned)?.text).toBe('在图书馆认识的');
    expect(edited.forgotten[0]).toMatchObject({ edited: true });
  });
});

describe('不要再记', () => {
  const forgotten = [{ id: 'a', text: '喜欢喝冰美式', at: '' }];
  it('换个说法也认得，相反或无关的不受影响', () => {
    expect(isForgotten('- [2026/12/25] 偏好习惯：喜欢喝冰美式', forgotten)).toBe(true);
    expect(isForgotten('用户平时喜欢喝冰美式咖啡', forgotten)).toBe(true);
    expect(isForgotten('不喜欢喝冰美式了', forgotten)).toBe(false);
    expect(isForgotten('喜欢打羽毛球', forgotten)).toBe(false);
  });

  it('标为重要的不会因为条数满了被淘汰', () => {
    let md = '';
    let stats = {} as MemoryState['stats'];
    for (let i = 0; i < 6; i += 1) {
      const fact = ['养了一只橘猫', '周五打羽毛球', '在学法语口语', '搬家去了成都', '爷爷是木匠', '迷上拼乐高'][i];
      ({ memoriesMd: md, stats } = addMemoryWithRetention(md, fact, stats, { cap: 3 }));
      if (i === 0) stats = { [memoryKey(fact)]: { importance: 0, recallCount: 0, pinned: true } };
    }
    expect(md).toContain('橘猫');
    expect(parseMemoryItems(md)).toHaveLength(3);
  });
});

describe('存储与接口', () => {
  let slug = '';
  let other = '';
  let modelSays: string | null = null;
  const bodies: string[] = [];
  const json = (url: string, body: unknown, method = 'POST') =>
    new Request(`http://localhost${url}`, { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const call = async (body: unknown, target = slug) => {
    const res = await POST(json('/m', body), { params: Promise.resolve({ slug: target }) });
    return { status: res.status, ...(await res.json()) };
  };
  const find = async (word: string) => {
    const p = (await storageRepo.getPersona(slug))!;
    return parseMemoryItems(p.memoriesMd, p.spec?.memoryStats).find((i) => i.text.includes(word));
  };
  const about = async (body: unknown) => (await putAboutMe(json('/a', body, 'PUT'))).json();

  beforeEach(async () => {
    modelSays = null;
    bodies.length = 0;
    const list = (await storageRepo.listPersonas()).filter((p) => !p.isMaster && p.slug !== 'master-bot');
    [slug, other] = list.map((p) => p.slug);
    await storageRepo.updatePersona(slug, (p) => ({
      ...p, memoriesMd: '# 记忆\n', spec: { ...p.spec!, memoryStats: {}, forgotten: [], userImpression: undefined },
    }));
    await storageRepo.saveSettings({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9999/v1', aboutMe: undefined });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      if (modelSays === null) throw new TypeError('fetch failed');
      if (!JSON.parse(String(init?.body ?? '{}')).stream) return Response.json({ choices: [{ message: { content: modelSays } }] });
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: modelSays } }] })}\n\ndata: [DONE]\n\n`, {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('删掉后，聊天记录还在、连续整理多轮（离线与模型都再次提到）也不写回', async () => {
    const said = '我平时最爱吃辣火锅，而且对芒果过敏';
    await storageRepo.saveConversation(slug, [
      { id: 'm1', role: 'user', content: said, timestamp: new Date().toISOString() },
      { id: 'm2', role: 'assistant', content: '记下啦', timestamp: new Date().toISOString() },
    ]);
    await consolidatePersonaEvolution(slug, { force: true });
    for (let item = await find('辣火锅'); item; item = await find('辣火锅')) {
      expect((await call({ action: 'delete', line: item.line, raw: item.raw })).status).toBe(200);
    }
    modelSays = JSON.stringify({
      memories: [{ text: '用户最爱吃辣火锅', quote: said }], habits: [{ text: '用户平时最爱吃辣火锅', quote: said }],
      userImpression: { summary: '最爱吃辣火锅', observedHabits: [{ text: '平时最爱吃辣火锅', quote: said }] },
    });
    for (let i = 0; i < 5; i += 1) {
      if (i > 2) modelSays = null;
      await consolidatePersonaEvolution(slug, { force: true });
      await autoPersistTurnMemory(slug, said, '记下啦');
    }
    const p = (await storageRepo.getPersona(slug))!;
    expect(p.memoriesMd).not.toContain('辣火锅');
    expect(p.spec?.userImpression?.observedHabits ?? []).not.toContain('平时最爱吃辣火锅');
    expect(bodies.some((b) => b.includes('用户要求不要再记的内容'))).toBe(true);
  });

  it('回滚旧版本和导出都不带回删掉的记忆；名单不外带', async () => {
    await storageRepo.updatePersona(slug, (p) => ({ ...p, memoriesMd: '# 记忆\n- 秘密甲\n- 留下乙\n' }));
    const snap = await storageRepo.createSnapshot(slug, '测试');
    const item = (await find('秘密甲'))!;
    await call({ action: 'delete', line: item.line, raw: item.raw });
    expect(JSON.stringify(await storageRepo.exportSoulBundle(slug))).not.toContain('秘密甲');
    const back = await storageRepo.rollbackSnapshot(slug, snap!.id);
    expect(back?.memoriesMd).toBe('# 记忆\n- 留下乙\n');
    expect(back?.spec?.forgotten?.[0].text).toBe('秘密甲');
  });

  it('过期的操作返回 409 和最新资料；参数不对 400；角色不存在 404', async () => {
    const stale = await call({ action: 'delete', line: 1, raw: '- 早没了' });
    expect(stale).toMatchObject({ status: 409, persona: { slug } });
    expect((await call({ action: 'delete' })).status).toBe(400);
    expect((await call({ action: 'allow', id: 'x' }, 'no-such-one')).status).toBe(404);
  });

  it('「关于我」默认谁都不知道，只进授权角色的单聊提示词，群聊不带', async () => {
    modelSays = '嗯嗯';
    const prompt = async (target: string, extra = {}) => {
      bodies.length = 0;
      await executeGrokChatTurn(
        { slug: target, messages: [{ role: 'user', content: '晚上吃什么', timestamp: new Date().toISOString() }], thinkMode: false, deepSearch: false, ...extra },
        () => {}
      );
      expect(bodies.length).toBeGreaterThan(0);
      return bodies.join('');
    };
    await about({ info: { avoid: '花生过敏' } });
    expect(await prompt(slug)).not.toContain('花生过敏');
    await about({ slug, shared: true });
    expect(await prompt(slug)).toContain('花生过敏');
    expect(await prompt(other)).not.toContain('花生过敏');
    expect(await prompt(slug, { skipPersistence: true })).not.toContain('花生过敏');
    await about({ slug, shared: false });
    expect(await prompt(slug)).not.toContain('花生过敏');
  });

  it('「关于我」不会被设置页带出或盖掉', async () => {
    await about({ info: { nickname: '阿宁' } });
    await about({ slug, shared: true });
    expect(JSON.stringify(await (await getSettings()).json())).not.toContain('阿宁');
    await putSettings(json('/s', { theme: 'dark', aboutMe: { info: {}, sharedWith: [other] } }, 'PUT'));
    expect((await (await getAboutMe()).json()).aboutMe).toEqual({ info: { nickname: '阿宁' }, sharedWith: [slug] });
    expect((await putAboutMe(json('/a', { slug: 'no-such-one', shared: true }, 'PUT'))).status).toBe(404);
  });
});
