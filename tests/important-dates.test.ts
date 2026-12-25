import { describe, expect, it } from 'vitest';
import {
  buildDatesDirective,
  captureDates,
  describeDate,
  dropOldDone,
  findDue,
  isReminderRequest,
  markFired,
  markMentioned,
  parseDateInput,
  type PersonaDate,
} from '@/lib/persona/dates';

// 2026-12-24 周四 15:00
const NOW = new Date(2026, 11, 24, 15, 0);
let n = 0;
const id = () => `d${++n}`;
const capture = (text: string, existing: PersonaDate[] = [], now = NOW) => captureDates(existing, text, now, id);
const said = (text: string, now = NOW) => capture(text, [], now).added.map((d) => describeDate(d, now));
const iso = (...a: [number, number, number, number?, number?]) => new Date(a[0], a[1] - 1, a[2], a[3] ?? 0, a[4] ?? 0).toISOString();
const reminder = (at: string, extra: Partial<PersonaDate> = {}): PersonaDate => ({
  id: id(), kind: 'reminder', title: '吃药', at, createdAt: iso(2026, 1, 1), ...extra,
});
const yearly = (month: number, day: number, extra: Partial<PersonaDate> = {}): PersonaDate => ({
  id: id(), kind: 'yearly', title: '我的生日', month, day, createdAt: iso(2020, 1, 1), ...extra,
});

describe('从聊天里记提醒', () => {
  it.each([
    ['明天8点提醒我吃药', '明天 8:00「吃药」'],
    ['提醒我明天下午3点开会', '明天 15:00「开会」'],
    ['提醒我一下，后天上午10点半去体检', '后天 10:30「去体检」'],
    ['明天8点\n提醒我吃药', '明天 8:00「吃药」'],
    ['我明天8点要开会，记得提醒我', '明天 8:00「开会」'],
    ['明早7点叫我起床', '明天 7:00「起床」'],
    ['半小时后提醒我关火', '今天 15:30「关火」'],
    ['10分钟后提醒我回电话', '今天 15:10「回电话」'],
    ['过两个小时提醒我收衣服吧', '今天 17:00「收衣服」'],
    ['1月15号提醒我交房租', '2027 年 1 月 15 日 9:00「交房租」'],
    ['早上8点提醒我喝水', '明天 8:00「喝水」'],
    ['每天晚上10点提醒我睡觉', '每天 22:00「睡觉」'],
    ['以后每周一早上9点提醒我交周报', '每周一 9:00「交周报」'],
    ['别忘了明天8点提醒我吃药', '明天 8:00「吃药」'],
  ])('%s', (text, expected) => expect(said(text)).toEqual([expected]));

  it('每周的提醒：今天还没到点就从今天开始', () => {
    expect(capture('每周四晚上8点提醒我倒垃圾').added[0].at).toBe(iso(2026, 12, 24, 20));
    expect(capture('每周四上午8点提醒我倒垃圾').added[0].at).toBe(iso(2026, 12, 31, 8));
  });

  it.each([
    '老师昨天提醒我8点交作业', '谢谢你提醒我', '以后叫我小王', '老板明天8点叫我去开会', '明天8点开会', '你上次提醒我8点吃药我忘了',
  ])('不是请求：%s', (text) => {
    const r = capture(text);
    expect(r.added).toEqual([]);
    expect(r.problem).toBeUndefined();
  });

  it('说不清的不乱记，说明原因', () => {
    expect(capture('记得提醒我吃药').problem).toBe('no-time');
    expect(capture('今天8点半上午提醒我吃药').problem).toBe('past');
    expect(capture('每个月5号提醒我还信用卡').problem).toBe('repeat');
    for (const p of ['记得提醒我吃药', '每个月5号提醒我还信用卡']) expect(capture(p).added).toEqual([]);
  });

  it('同一句话重试不多记；不同时间的同一件事各记各的，说「改」才替换', () => {
    const first = capture('明天8点提醒我吃药');
    expect(capture('明天8点提醒我吃药', first.dates).added).toEqual([]);
    const later = new Date(NOW.getTime() + 60_000);
    expect(capture('明天8点提醒我吃药', first.dates, later).dates).toHaveLength(1);
    expect(capture('明天12点提醒我吃药', first.dates, later).dates).toHaveLength(2);
    const changed = capture('改到明天9点提醒我吃药', first.dates, later);
    expect(changed.dates.map((d) => describeDate(d, NOW))).toEqual(['明天 9:00「吃药」']);
  });

  it('取消：认得是哪件事才删；只想跳过一次的不整个删掉', () => {
    const { dates } = capture('每天8点提醒我吃药。明天10点提醒我开会');
    expect(dates).toHaveLength(2);
    expect(capture('不用提醒我开会了', dates).removed.map((d) => d.title)).toEqual(['开会']);
    expect(capture('不用提醒我了', dates)).toMatchObject({ removed: [], problem: 'which' });
    expect(capture('明天不用提醒我吃药', dates)).toMatchObject({ removed: [], problem: 'skip-once' });
    expect(capture('不用提醒我了', dates.slice(1)).dates).toEqual([]);
    expect(isReminderRequest('别忘了提醒我')).toBe(true);
    expect(isReminderRequest('今天好累')).toBe(false);
  });
});

describe('从聊天里记生日和纪念日', () => {
  it.each([
    ['我的生日是3月5号', '每年 3 月 5 日「我的生日」'],
    ['对了，3月5号是我生日', '每年 3 月 5 日「我的生日」'],
    ['我生日1995年3月5日', '每年 3 月 5 日「我的生日」'],
    ['我生日12月20号', '每年 12 月 20 日「我的生日」'],
    ['后天我生日', '每年 12 月 26 日「我的生日」'],
    ['我妈的生日是2月29号', '每年 2 月 29 日「我妈的生日」'],
    ['8月8号是你的生日', '每年 8 月 8 日「TA 的生日」'],
    ['我们是5月20号在一起的', '每年 5 月 20 日「在一起纪念日」'],
    ['10月1号是我们结婚纪念日', '每年 10 月 1 日「结婚纪念日」'],
  ])('%s', (text, expected) => expect(said(text)).toEqual([expected]));

  it.each([
    '我生日是什么时候', '你还记得3月5号是我生日吗？', '祝你生日快乐', '3月5号给我过生日', '5月20号准备结婚', '离我生日还有3天', '月底我生日', '3月5号去玩',
  ])('不记：%s', (text) => expect(said(text)).toEqual([]));

  it('农历不记，让 TA 问公历；说错了再说一次会改过来', () => {
    expect(capture('我生日是农历八月十五号')).toMatchObject({ added: [], problem: 'lunar' });
    const first = capture('我生日是3月5号');
    const fixed = capture('说错了，我生日是3月6号', first.dates, new Date(NOW.getTime() + 60_000));
    expect(fixed.dates.map((d) => d.day)).toEqual([6]);
  });
});

describe('什么时候该发', () => {
  it('提醒到点才发，发过不再发；迟到会标出来', () => {
    const r = reminder(iso(2026, 12, 24, 15));
    expect(findDue([r], new Date(2026, 11, 24, 14, 59))).toEqual([]);
    const [due] = findDue([r], NOW);
    expect(due.late).toBe(false);
    expect(findDue([markFired(r, due, NOW)], new Date(2027, 0, 1))).toEqual([]);
    expect(findDue([r], new Date(2026, 11, 26, 9))[0].late).toBe(true);
  });

  it('重复提醒：错过好几次只补一次，然后跳到下一个未来时刻', () => {
    const daily = reminder(iso(2026, 12, 20, 8), { repeat: 'daily' });
    const next = markFired(daily, findDue([daily], NOW)[0], NOW);
    expect(next.at).toBe(iso(2026, 12, 25, 8));
    const weekly = reminder(iso(2026, 12, 24, 8), { repeat: 'weekly' });
    expect(markFired(weekly, findDue([weekly], NOW)[0], NOW).at).toBe(iso(2026, 12, 31, 8));
  });

  it('生日：当天发、一年一次、三天内补，跨年也算', () => {
    const b = yearly(12, 31);
    expect(findDue([b], new Date(2026, 11, 30, 12))).toEqual([]);
    const [due] = findDue([b], new Date(2026, 11, 31, 9));
    expect(due.late).toBe(false);
    const done = markFired(b, due, new Date(2026, 11, 31, 9));
    expect(findDue([done], new Date(2027, 0, 1, 9))).toEqual([]);
    expect(findDue([b], new Date(2027, 0, 2, 9))[0]).toMatchObject({ late: true, key: '2026' });
    expect(findDue([b], new Date(2027, 0, 4, 9))).toEqual([]);
    expect(findDue([done], new Date(2027, 11, 31, 9))).toHaveLength(1);
  });

  it('2 月 29 日：平年在 28 日过，闰年在 29 日过', () => {
    const b = yearly(2, 29);
    expect(findDue([b], new Date(2027, 1, 28, 9))[0].late).toBe(false);
    expect(findDue([b], new Date(2028, 1, 28, 9))).toEqual([]);
    expect(findDue([b], new Date(2028, 1, 29, 9))[0].late).toBe(false);
  });

  it('日子过了才告诉 TA 的，不补祝福；当天说的由这轮回复祝福', () => {
    expect(findDue([yearly(12, 23, { createdAt: iso(2026, 12, 24, 14) })], NOW)).toEqual([]);
    const { dates } = capture('今天我生日');
    expect(dates[0].doneYear).toBe(2026);
    expect(findDue(dates, NOW)).toEqual([]);
  });

  it('聊天里已经祝福过就不再单独发', () => {
    const [d] = markMentioned([yearly(12, 24)], '生日快乐呀', NOW);
    expect(d.doneYear).toBe(2026);
    expect(markMentioned([yearly(12, 24)], '在干嘛', NOW)[0].doneYear).toBeUndefined();
    expect(markMentioned([yearly(12, 25)], '生日快乐呀', NOW)[0].doneYear).toBeUndefined();
  });

  it('发过一周的一次性提醒清掉', () => {
    const list = [reminder(iso(2026, 12, 1), { doneAt: iso(2026, 12, 1) }), reminder(iso(2026, 12, 23), { doneAt: iso(2026, 12, 23) })];
    expect(dropOldDone(list, NOW)).toHaveLength(1);
  });
});

describe('给模型的说明与界面输入', () => {
  it('平时不占篇幅；记下、临近、当天才写', () => {
    const quiet = { dates: [yearly(6, 1), reminder(iso(2027, 1, 1, 8))], added: [], removed: [] };
    expect(buildDatesDirective(quiet, '在干嘛', NOW)).toBe('');
    expect(buildDatesDirective(quiet, '你要提醒我什么来着', NOW)).toContain('吃药');
    const c = capture('明天8点提醒我吃药');
    expect(buildDatesDirective(c, '明天8点提醒我吃药', NOW)).toContain('明天 8:00「吃药」');
    // 真模型曾一边答应一边说「我不能主动提醒，你设个闹钟」
    expect(buildDatesDirective(c, '明天8点提醒我吃药', NOW)).toContain('到点会真的由你发消息过去');
    expect(buildDatesDirective({ dates: [yearly(12, 24)], added: [], removed: [] }, '早', NOW)).toContain('今天是');
    expect(buildDatesDirective({ dates: [yearly(12, 26)], added: [], removed: [] }, '早', NOW)).toContain('还有 2 天');
    expect(buildDatesDirective(capture('记得提醒我吃药'), '记得提醒我吃药', NOW)).toContain('没说清时间');
  });

  it('校验', () => {
    expect(parseDateInput({ kind: 'yearly', title: ' 生日 ', month: 2, day: 29 }, NOW)).toEqual({ kind: 'yearly', title: '生日', month: 2, day: 29 });
    expect(parseDateInput({ kind: 'yearly', title: 'x', month: 2, day: 30 }, NOW)).toBe('没有这一天');
    expect(parseDateInput({ kind: 'reminder', title: 'x', at: iso(2026, 12, 24, 14) }, NOW)).toContain('过去');
    expect(parseDateInput({ kind: 'reminder', title: '', at: iso(2027, 1, 1) }, NOW)).toContain('什么事');
    expect(parseDateInput(null, NOW)).toBeTypeOf('string');
    expect(parseDateInput({ kind: 'reminder', title: 'x', at: iso(2027, 1, 1), repeat: 'hourly' }, NOW)).not.toHaveProperty('repeat');
  });
});
