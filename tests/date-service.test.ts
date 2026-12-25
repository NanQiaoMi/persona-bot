import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, GET, POST } from '@/app/api/personas/[slug]/dates/route';
import { executeGrokChatTurn, type StreamEvent } from '@/lib/grok/stream-orchestrator';
import { fixedText, runDueDates, saysIt } from '@/lib/proactive/date-service';
import { findDue, type PersonaDate } from '@/lib/persona/dates';
import { storageRepo } from '@/lib/storage/repository';

let slug = '';
let modelSays: string | null = null;
let onModelCall: () => Promise<void> = async () => {};
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const item = (at: string, extra: Partial<PersonaDate> = {}): PersonaDate => ({
  id: 'r1', kind: 'reminder', title: '交房租', at, createdAt: ago(9999), ...extra,
});
const put = (...items: PersonaDate[]) => storageRepo.updateDates(slug, () => items);
const chat = async () => (await storageRepo.getConversation(slug, 0)).map((m) => m.content);

beforeEach(async () => {
  modelSays = null;
  onModelCall = async () => {};
  const list = await storageRepo.listPersonas();
  slug = list.find((p) => !p.isMaster && p.slug !== 'master-bot')!.slug;
  for (const p of list) await storageRepo.updateDates(p.slug, () => []);
  await storageRepo.saveConversation(slug, []);
  const settings = await storageRepo.getSettings();
  vi.spyOn(storageRepo, 'getSettings').mockResolvedValue({ ...settings, llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9999/v1' });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    await onModelCall();
    if (modelSays === null) throw new TypeError('fetch failed');
    if (!JSON.parse(String(init?.body ?? '{}')).stream) {
      return Response.json({ choices: [{ message: { content: modelSays } }] });
    }
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: modelSays } }] })}\n\ndata: [DONE]\n\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('准点通道', () => {
  it('模型不可用时用固定话提醒；几个标签页同时问也只发一条', async () => {
    await put(item(ago(1)));
    const all = await Promise.all([runDueDates(), runDueDates(), runDueDates()]);
    expect(all.flat()).toHaveLength(1);
    expect(all.flat()[0]).toMatchObject({ slug, kind: 'reminder', message: { proactive: 'reminder' } });
    expect(await chat()).toEqual(['到点啦，提醒你：交房租']);
    expect((await storageRepo.getDates(slug))[0].doneAt).toBeTruthy();
    expect(await runDueDates()).toEqual([]);
  });

  it('写进聊天后、记成已发之前断电：重启后不会再发一遍', async () => {
    const r = item(ago(1));
    await put(r);
    await runDueDates();
    await put(r); // 状态回到「没发过」
    expect(await runDueDates()).toEqual([]);
    expect(await chat()).toHaveLength(1);
    expect((await storageRepo.getDates(slug))[0].doneAt).toBeTruthy();
  });

  it('模型写得对就用模型的，跑题就用固定话', async () => {
    modelSays = '喂 房租该交了';
    await put(item(ago(1)));
    await runDueDates();
    modelSays = '在干嘛呢';
    await put(item(ago(1), { id: 'r2' }));
    await runDueDates();
    expect(await chat()).toEqual(['喂 房租该交了', '到点啦，提醒你：交房租']);
  });

  it('生成的几秒里取消或改期了，就不发', async () => {
    modelSays = '房租该交了';
    await put(item(ago(1)));
    onModelCall = async () => void (await put());
    expect(await runDueDates()).toEqual([]);
    await put(item(ago(1)));
    onModelCall = async () => void (await put(item(new Date(Date.now() + 3_600_000).toISOString())));
    expect(await runDueDates()).toEqual([]);
    expect(await chat()).toEqual([]);
  });

  it('错过的补上，写明原定时间', () => {
    const now = new Date(2026, 11, 25, 9);
    const [due] = findDue([item(new Date(2026, 11, 24, 8).toISOString())], now);
    expect(fixedText(due, now)).toContain('昨天 8:00');
    expect(saysIt('房租记得交', due, now)).toBe(false);
    expect(saysIt('昨天8:00就该叫你交房租的', due, now)).toBe(true);
  });

  it('祝福在凌晨先不发，提醒照发', async () => {
    // 保存前会按当前时间再核对一次，所以整个时钟都拨到凌晨 3 点；否则在 0–3 点跑测试会失败
    const night = new Date(2026, 5, 15, 3, 0, 0);
    vi.useFakeTimers({ toFake: ['Date'], now: night });
    const birthday: PersonaDate = {
      id: 'b', kind: 'yearly', title: '我的生日', month: night.getMonth() + 1, day: night.getDate(), createdAt: '2020-01-01T00:00:00.000Z',
    };
    await put(birthday, item(new Date(night.getTime() - 60_000).toISOString()));
    expect((await runDueDates(night)).map((s) => s.kind)).toEqual(['reminder']);
    expect((await storageRepo.getDates(slug))[0].doneYear).toBeUndefined();
  });
});

describe('聊天里记下', () => {
  const say = (content: string, timestamp = new Date().toISOString(), regenerate = false) => {
    const events: StreamEvent[] = [];
    return executeGrokChatTurn(
      { slug, messages: [{ role: 'user', content, timestamp }], thinkMode: false, deepSearch: false, regenerate },
      (e) => void events.push(e)
    ).then(() => events.filter((e) => e.type === 'dates'));
  };

  it('记下并告诉你；删掉后重新生成不会又记回来', async () => {
    modelSays = '行 记下了';
    const at = new Date().toISOString();
    expect((await say('明天8点提醒我交房租', at))[0]).toMatchObject({ text: '已记下：明天 8:00「交房租」' });
    const sentPrompt = vi.mocked(fetch).mock.calls.map((c) => String(c[1]?.body)).join('');
    expect(sentPrompt).toContain('你刚记下');
    await put();
    expect(await say('明天8点提醒我交房租', at, true)).toEqual([]);
    expect(await storageRepo.getDates(slug)).toEqual([]);
  });

  it('平常聊天不建文件、不提示', async () => {
    modelSays = '嗯';
    const spy = vi.spyOn(storageRepo, 'updateDates');
    expect(await say('今天好累')).toEqual([]);
    expect(await spy.mock.results[0].value).toEqual([]);
  });
});

describe('接口', () => {
  const ctx = (s = slug) => ({ params: Promise.resolve({ slug: s }) });
  const post = (body: unknown, s?: string) =>
    POST(new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }), ctx(s));

  it('添加、修改、删除', async () => {
    const add = await (await post({ kind: 'yearly', title: '我的生日', month: 3, day: 5 })).json();
    const { id } = add.items[0];
    const edited = await (await post({ id, kind: 'yearly', title: '我的生日', month: 3, day: 6 })).json();
    expect(edited.items).toMatchObject([{ id, day: 6 }]);
    expect((await (await GET(new Request('http://x/'), ctx())).json()).items).toHaveLength(1);
    const left = await DELETE(new Request(`http://x/?id=${id}`, { method: 'DELETE' }), ctx());
    expect((await left.json()).items).toEqual([]);
  });

  it('不合法、已删除、角色不存在', async () => {
    expect((await post({ kind: 'yearly', title: 'x', month: 2, day: 30 })).status).toBe(400);
    expect((await post({ id: 'gone', kind: 'yearly', title: 'x', month: 2, day: 3 })).status).toBe(409);
    expect((await post({ kind: 'yearly', title: 'x', month: 2, day: 3 }, 'nobody-here')).status).toBe(404);
  });
});
