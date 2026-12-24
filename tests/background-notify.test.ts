import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as tick } from '@/app/api/proactive/tick/route';
import {
  backgroundAllowed,
  DEFAULT_BACKGROUND_NOTIFY,
  inQuietHours,
  notificationText,
  parseBackgroundNotify,
} from '@/lib/proactive/background-notify';
import { runOutreach } from '@/lib/proactive/outreach-service';
import { createTabPresence, type TabPresence } from '@/lib/proactive/tab-presence';
import { storageRepo } from '@/lib/storage/repository';
import { parseSettingsFields } from '@/lib/storage/settings-patch';

const at = (h: number, m = 0, day = 20) => new Date(2026, 9, day, h, m);
const ON = { ...DEFAULT_BACKGROUND_NOTIFY, enabled: true };

describe('后台提醒：规则', () => {
  it('免打扰可以跨过半夜；起止相同表示不设', () => {
    const night = { quietStart: 23, quietEnd: 8 };
    expect([22, 23, 0, 7, 8].map((h) => inQuietHours(night, at(h)))).toEqual([false, true, true, true, false]);
    const noon = { quietStart: 12, quietEnd: 14 };
    expect([11, 12, 13, 14].map((h) => inQuietHours(noon, at(h)))).toEqual([false, true, true, false]);
    expect(Array.from({ length: 24 }, (_, h) => inQuietHours({ quietStart: 9, quietEnd: 9 }, at(h))).some(Boolean)).toBe(false);
  });

  it('默认关闭；上限只数当天的后台消息', () => {
    expect(backgroundAllowed(undefined, [], at(15))).toBe(false);
    expect(backgroundAllowed(DEFAULT_BACKGROUND_NOTIFY, [], at(15))).toBe(false);
    const bg = (d: Date) => ({ slug: 'a', at: d.toISOString(), background: true as const });
    const log = [bg(at(10)), bg(at(20, 0, 19)), { slug: 'b', at: at(11).toISOString() }];
    expect(backgroundAllowed({ ...ON, dailyMax: 2 }, log, at(15))).toBe(true);
    expect(backgroundAllowed({ ...ON, dailyMax: 1 }, log, at(15))).toBe(false);
  });

  it('通知可隐藏正文；太长截断；只有图时也有文字', () => {
    expect(notificationText('鹿汐', '在吗\n看这个', false)).toEqual({ title: '鹿汐', body: '在吗 看这个' });
    expect(notificationText('鹿汐', '秘密', true).body).not.toContain('秘密');
    expect(notificationText('鹿汐', '', false).body).toBe('发来一条新消息');
    expect(Array.from(notificationText('鹿汐', '😀'.repeat(200), false).body)).toHaveLength(121);
  });

  it('不合法的设置不保存', () => {
    expect(parseBackgroundNotify({ ...ON, extra: 1 })).toEqual(ON);
    for (const bad of [{ quietStart: 24 }, { quietEnd: -1 }, { dailyMax: 0 }, { dailyMax: 99 }, { enabled: 'yes' }]) {
      expect(parseBackgroundNotify({ ...ON, ...bad })).toBeNull();
      expect(parseSettingsFields({ backgroundNotify: { ...ON, ...bad } })).toHaveProperty('error');
    }
    expect(parseSettingsFields({})).toEqual({ patch: {} });
  });
});

describe('后台提醒：服务端把关', () => {
  beforeEach(() => storageRepo.updateOutreachState(() => ({ log: [] })));
  afterEach(() => storageRepo.saveSettings({ backgroundNotify: DEFAULT_BACKGROUND_NOTIFY }));
  const run = (now: Date) => runOutreach({ mode: 'background', now, random: () => 0 });

  it('没打开、免打扰时段都不发，也不改「上次在线时间」', async () => {
    await storageRepo.saveSettings({ backgroundNotify: DEFAULT_BACKGROUND_NOTIFY });
    expect(await run(at(15))).toEqual([]);
    await storageRepo.saveSettings({ backgroundNotify: { ...ON, quietStart: 14, quietEnd: 16 } });
    expect(await run(at(15))).toEqual([]);
    expect((await storageRepo.getOutreachState()).lastSeenAt).toBeUndefined();
  });

  it('打开后能发，记为后台消息；到每日上限就停，第二天恢复', { timeout: 30_000 }, async () => {
    await storageRepo.saveSettings({ backgroundNotify: { ...ON, dailyMax: 1 } });
    const first = await run(at(15));
    expect(first).toHaveLength(1);
    expect((await storageRepo.getOutreachState()).log).toMatchObject([{ slug: first[0].slug, background: true }]);
    expect(await run(at(18))).toEqual([]);
    expect(await run(at(15, 0, 21))).toHaveLength(1);
  });

  it('接口认得 background，没打开时返回空', async () => {
    const res = await tick(new Request('http://127.0.0.1/api/proactive/tick', { method: 'POST', body: '{"mode":"background"}' }));
    expect(await res.json()).toEqual({ success: true, sent: [] });
  });
});

describe('后台提醒：多个标签页', () => {
  /** 与浏览器 Web Locks 一致的最小实现：同名锁排队，放开后交给下一个 */
  function fakeLocks() {
    let tail: Promise<unknown> = Promise.resolve();
    return {
      request: (_name: string, _options: LockOptions, run: () => unknown) => {
        const mine = tail.then(run);
        tail = mine.catch(() => {});
        return mine;
      },
    } as unknown as LockManager;
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));
  let tabs: TabPresence[] = [];
  afterEach(() => {
    tabs.forEach((t) => t.close());
    tabs = [];
  });

  it('只有一个负责后台检查；它关掉后由下一个接手', async () => {
    const locks = fakeLocks();
    tabs = [0, 1, 2].map(() => createTabPresence({ isVisible: () => false, locks }));
    await settle();
    expect(tabs.map((t) => t.isLeader())).toEqual([true, false, false]);
    tabs[0].close();
    await settle();
    expect(tabs.map((t) => t.isLeader())).toEqual([false, true, false]);
  });

  it('任何一个标签页正被看着，就知道不用提醒', async () => {
    let watching = false;
    tabs = [
      createTabPresence({ isVisible: () => false, waitMs: 100 }),
      createTabPresence({ isVisible: () => watching, waitMs: 100 }),
    ];
    expect(await tabs[0].anyoneVisible()).toBe(false);
    watching = true;
    expect(await tabs[0].anyoneVisible()).toBe(true);
    expect(await tabs[1].anyoneVisible()).toBe(true);
  });

  it('没有 Web Locks 的环境（局域网 http）不做后台检查', async () => {
    tabs = [createTabPresence({ isVisible: () => false })];
    await settle();
    expect(tabs[0].isLeader()).toBe(false);
  });
});
