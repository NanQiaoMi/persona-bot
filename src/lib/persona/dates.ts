/**
 * 「日子」：到点提醒，以及每年的生日、纪念日。
 * 这里只放规则（识别、到期判断、说明文字），全部是纯函数；存取在仓储层，发送在 proactive/date-service。
 */
import { parseMonthDay, parseSpokenDateTime, parseTimeOffset, stripTimeWords } from './date-parse';

export type DateRepeat = 'daily' | 'weekly';

export interface PersonaDate {
  id: string;
  kind: 'reminder' | 'yearly';
  /** 要提醒的事，或「我的生日」这类日子的名字（用你的口吻） */
  title: string;
  /** 提醒：下一次的时间（ISO） */
  at?: string;
  /** 提醒：不填就是只提醒一次 */
  repeat?: DateRepeat;
  /** 每年：1–12 月、几号 */
  month?: number;
  day?: number;
  /** 一次性提醒：发出的时间 */
  doneAt?: string;
  /** 每年：已经祝福过的那一年 */
  doneYear?: number;
  /** 从哪句话记下的；手动添加的没有 */
  source?: { text: string; at: string };
  createdAt: string;
}

/** 识别到了意思但没法记，让 TA 顺口说明或追问 */
export type DateProblem = 'no-time' | 'past' | 'repeat' | 'lunar' | 'which' | 'skip-once';

export interface CapturedDates {
  dates: PersonaDate[];
  added: PersonaDate[];
  removed: PersonaDate[];
  problem?: DateProblem;
}

export const MAX_DATES = 200;
export const TITLE_MAX = 30;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 超过这么久才发出的，算迟到，要说明原定时间 */
export const LATE_AFTER_MS = 10 * MINUTE;
/** 生日、纪念日错过几天内还补一句 */
const BELATED_DAYS = 3;
const UPCOMING_DAYS = 3;
const DONE_KEEP_MS = 7 * DAY;

const TRIGGER = /提醒(?:一下|下)?我(?:一下|一声)?|(?:记得|别忘了|到时候?|到点)(?:再)?[叫喊]我(?:一下|一声)?|[叫喊]我(?=起床|一下|一声|醒)(?:一下|一声)?/;
/** 说的是别人提醒、以前提醒过、或者客气话 */
const NOT_REQUEST = /(?:没有?|谢谢你?|多亏你?|幸好你?|上次|刚才|刚刚|昨天|之前|老师|老板|医生|同事|他|她|妈|爸)[^，。]{0,6}(?:提醒|叫|喊)/;
const CANCEL = /(?:不用|别(?!忘)|不要(?!忘)|不必|取消)[^，。]{0,10}(?:提醒|闹钟|[叫喊]我)/;
const LUNAR = /农历|阴历|旧历/;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());

export function isReminderRequest(text: string): boolean {
  return CANCEL.test(text) || (TRIGGER.test(text) && !NOT_REQUEST.test(text));
}

function tidyTitle(raw: string): string {
  const text = raw
    .split(/[，,、。！？!?\n]/)
    .map((s) => s.trim())
    .filter(Boolean)[0] ?? '';
  return text
    .replace(/^(?:你|请|麻烦|帮我|可以|能不能|能|记得|到时候?|到点|以后|我|还?要|得|的时候|时候?|去?一下)+/, '')
    .replace(/(?:好不好|行不行|可以吗|行吗|好吗|谢谢|[吧啊呀哦喔吗呢嘛哈～~.…])+$/, '')
    .slice(0, TITLE_MAX);
}

function reminderTitle(sentence: string): string {
  const m = sentence.match(TRIGGER)!;
  const before = sentence.slice(0, m.index);
  const after = sentence.slice(m.index! + m[0].length);
  return tidyTitle(stripTimeWords(after)) || tidyTitle(stripTimeWords(before)) || '到点叫你';
}

/** 定下提醒的时刻；说不清时返回原因 */
function reminderTime(text: string, now: Date): { at: Date; repeat?: DateRepeat } | DateProblem {
  if (/每个?月|每年|每个?工作日|工作日|每隔|每个?小时|每半/.test(text)) return 'repeat';
  const offset = parseTimeOffset(text, now);
  if (offset) return { at: offset };

  const when = parseSpokenDateTime(text, now);
  if (!when) return 'no-time';
  let { clock } = when;
  if (!clock && when.day > startOfDay(now)) {
    // 只说了哪天：按说的时段取个合适的钟点
    const hour = /晚/.test(text) ? 20 : /下午/.test(text) ? 15 : /中午/.test(text) ? 12 : 9;
    clock = { hour, minute: 0 };
  }
  if (!clock) return 'no-time';
  const on = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), clock.hour, clock.minute);
  const at = on(when.day);

  if (/每天|每日|天天/.test(text)) {
    const today = on(startOfDay(now));
    return { at: today > now ? today : addDays(today, 1), repeat: 'daily' };
  }
  if (/每个?(?:周|星期|礼拜)[一二三四五六日天]/.test(text)) {
    // 今天正好是那天且还没到点，就从今天开始
    const weekAgo = addDays(at, -7);
    return { at: weekAgo > now ? weekAgo : at, repeat: 'weekly' };
  }
  if (/每个?(?:周|星期|礼拜)/.test(text)) return 'repeat';
  if (at > now) return { at };
  // 「早上 8 点提醒我」说在晚上：指明天；明说今天的就是已经过了
  return when.day.getTime() === startOfDay(now).getTime() && !/今[天晚早儿]/.test(text) ? { at: addDays(at, 1) } : 'past';
}

function cancelReminders(text: string, dates: PersonaDate[]): PersonaDate[] | DateProblem {
  const pending = dates.filter((d) => d.kind === 'reminder' && !d.doneAt);
  if (pending.length === 0) return [];
  const grams = (s: string) => Array.from({ length: Math.max(1, s.length - 1) }, (_, i) => s.slice(i, i + 2));
  let hit = pending.filter((d) => text.includes(d.title));
  if (hit.length === 0) hit = pending.filter((d) => grams(d.title).some((g) => text.includes(g)));
  if (hit.length === 0) {
    const rest = stripTimeWords(text).replace(/不用|别|不要|不必|取消|提醒|闹钟|[叫喊]?我|那个|的|了|吧|[，。！\s]/g, '');
    hit = pending.length === 1 && rest.length === 0 ? pending : [];
  }
  if (hit.length !== 1) return 'which';
  // 「今天不用提醒了」只想跳过一次，不能把每天的提醒整个删掉
  return hit[0].repeat && /今[天晚早]|明[天晚早]|这次/.test(text) ? 'skip-once' : hit;
}

function yearlyTitle(clause: string): string | null {
  if (/纪念日|(?:在一起|认识|结婚|领证)的/.test(clause)) {
    if (/结婚|领证/.test(clause)) return '结婚纪念日';
    if (/认识/.test(clause)) return '认识纪念日';
    if (/在一起/.test(clause)) return '在一起纪念日';
    return '纪念日';
  }
  const i = clause.indexOf('生日');
  if (i < 0) return null;
  const owner = stripTimeWords(clause.slice(0, i))
    .replace(/^(?:是|就|记住|记得|对了|其实|那天|哦|嗯|告诉你)+/, '')
    .replace(/(?:的|过|要|\d+岁)+$/, '');
  if (/^我(?:自己)?$/.test(owner)) return '我的生日';
  if (owner === '你') return 'TA 的生日';
  if (!/^[一-龥A-Za-z]{2,5}$/.test(owner) || /^[给帮要想陪在去到祝为替等离不没快这那]|[是吃买送做过]/.test(owner)) return null;
  return `${owner}的生日`;
}

function extractYearly(text: string, now: Date): Array<{ title: string; month: number; day: number }> | 'lunar' {
  const found: Array<{ title: string; month: number; day: number }> = [];
  for (const sentence of text.split(/(?<=[。！!\n?？])/)) {
    if (/[?？]|什么时候|几号|哪天|吗/.test(sentence)) continue;
    for (const clause of sentence.replace(/\s+/g, '').split(/[，,。！!；;]/)) {
      const title = yearlyTitle(clause);
      if (!title) continue;
      // 「在一起的」要像在说某一天，且说清几月几号
      const explicit = parseMonthDay(clause);
      if (!/生日|纪念日/.test(clause) && !(explicit && /是/.test(clause))) continue;
      if (LUNAR.test(clause)) return 'lunar';
      const relative = explicit ? null : parseSpokenDateTime(clause, now);
      const md = explicit ?? (relative && { month: relative.day.getMonth() + 1, day: relative.day.getDate() });
      // 「月底我生日」这类没说准哪天的不记
      if (!md || (!explicit && /[底末初]|下个?月(?!\S*[号日])/.test(clause))) continue;
      found.push({ title, ...md });
    }
  }
  return found;
}

/**
 * 从你说的一段话里记下、取消提醒和日子。saidAt 是你说这句话的时间。
 * 同一句话重复处理（重试、重新生成）不会多记一份。
 */
export function captureDates(
  existing: PersonaDate[],
  text: string,
  saidAt: Date,
  newId: () => string,
  /** 连发几条时的整段话：时间可能写在另一条里 */
  context = text
): CapturedDates {
  const none: CapturedDates = { dates: existing, added: [], removed: [] };
  const source = { text: text.replace(/\s+/g, ' ').trim().slice(0, 80), at: saidAt.toISOString() };
  if (existing.some((d) => d.source?.at === source.at && d.source.text === source.text)) return none;

  let dates = [...existing];
  const added: PersonaDate[] = [];
  const removed: PersonaDate[] = [];
  let problem: DateProblem | undefined;
  const base = () => ({ id: newId(), source, createdAt: saidAt.toISOString() });

  for (const sentence of text.split(/[。！？!?\n；;]/)) {
    if (CANCEL.test(sentence)) {
      const result = cancelReminders(sentence, dates);
      if (typeof result === 'string') problem = result;
      else {
        removed.push(...result);
        dates = dates.filter((d) => !result.includes(d));
      }
      continue;
    }
    if (!TRIGGER.test(sentence) || NOT_REQUEST.test(sentence)) continue;
    let time = reminderTime(sentence, saidAt);
    // 时间可能写在上一条：「明天 8 点」「提醒我吃药」
    if (time === 'no-time') time = reminderTime(context, saidAt);
    if (typeof time === 'string') {
      problem = time;
      continue;
    }
    const at = time.at.toISOString();
    const title = reminderTitle(sentence);
    const same = dates.find((d) => d.kind === 'reminder' && !d.doneAt && d.title === title);
    if (same?.at === at) continue;
    const item: PersonaDate = { ...base(), kind: 'reminder', title, at, ...(time.repeat ? { repeat: time.repeat } : {}) };
    if (same && /改/.test(sentence)) dates = dates.filter((d) => d !== same);
    dates.push(item);
    added.push(item);
  }

  const yearly = extractYearly(text, saidAt);
  if (yearly === 'lunar') problem ??= 'lunar';
  else {
    for (const y of yearly) {
      const same = dates.find((d) => d.kind === 'yearly' && d.title === y.title);
      if (same && same.month === y.month && same.day === y.day) continue;
      const isToday = y.month === saidAt.getMonth() + 1 && y.day === saidAt.getDate();
      const item: PersonaDate = {
        ...base(),
        kind: 'yearly',
        ...y,
        // 当天才说的，这轮回复就会祝福，不用再补一条
        ...(isToday ? { doneYear: saidAt.getFullYear() } : {}),
      };
      dates = [...dates.filter((d) => d !== same), item];
      added.push(item);
    }
  }
  if (added.length === 0 && removed.length === 0) return { ...none, problem };
  return { dates: dates.slice(-MAX_DATES), added, removed, problem };
}

/** 某年的这一天；平年的 2 月 29 日按 28 日过 */
export function yearlyOn(d: Pick<PersonaDate, 'month' | 'day'>, year: number): Date {
  const exact = new Date(year, d.month! - 1, d.day!);
  return exact.getMonth() === d.month! - 1 ? exact : new Date(year, d.month!, 0);
}

/** 下一次是哪天 / 什么时候；已经提醒过的一次性提醒返回 null */
export function nextOccurrence(d: PersonaDate, now: Date): Date | null {
  if (d.kind === 'reminder') return d.doneAt ? null : new Date(d.at!);
  const thisYear = yearlyOn(d, now.getFullYear());
  return thisYear >= startOfDay(now) ? thisYear : yearlyOn(d, now.getFullYear() + 1);
}

export interface DueDate {
  item: PersonaDate;
  /** 原定时间（每年的日子是当天 0 点） */
  scheduled: Date;
  /** 迟了多久还算准时之外 */
  late: boolean;
  /** 同一次只发一条的标识 */
  key: string;
}

/** 现在该发的：提醒到点就算；生日、纪念日当天算，错过三天内补 */
export function findDue(dates: PersonaDate[], now: Date): DueDate[] {
  const due: DueDate[] = [];
  for (const item of dates) {
    if (item.kind === 'reminder') {
      if (item.doneAt || !item.at) continue;
      const scheduled = new Date(item.at);
      if (scheduled > now) continue;
      due.push({ item, scheduled, late: now.getTime() - scheduled.getTime() > LATE_AFTER_MS, key: String(scheduled.getTime()) });
      continue;
    }
    // 跨年时，去年年底的日子也可能还在补祝福的范围内
    for (const year of [now.getFullYear(), now.getFullYear() - 1]) {
      const scheduled = yearlyOn(item, year);
      const days = Math.round((startOfDay(now).getTime() - scheduled.getTime()) / DAY);
      if (days < 0 || days > BELATED_DAYS || (item.doneYear ?? 0) >= year) continue;
      if (new Date(item.createdAt) >= addDays(scheduled, 1)) continue;
      due.push({ item, scheduled, late: days > 0, key: String(year) });
    }
  }
  return due.sort((a, b) => a.scheduled.getTime() - b.scheduled.getTime());
}

/** 发出之后的状态：一次性的记为完成，重复的跳到下一个未来时刻（中间错过的不逐个补） */
export function markFired(d: PersonaDate, due: DueDate, now: Date): PersonaDate {
  if (d.kind === 'yearly') return { ...d, doneYear: due.scheduled.getFullYear() };
  if (!d.repeat) return { ...d, doneAt: now.toISOString() };
  const step = d.repeat === 'daily' ? 1 : 7;
  let at = addDays(new Date(d.at!), step);
  while (at <= now) at = addDays(at, step);
  return { ...d, at: at.toISOString() };
}

/** 发过一周的一次性提醒不再保留 */
export function dropOldDone(dates: PersonaDate[], now: Date): PersonaDate[] {
  return dates.filter((d) => !d.doneAt || now.getTime() - Date.parse(d.doneAt) < DONE_KEEP_MS);
}

/** 聊天里已经祝福过，就不再单独发一条 */
export function markMentioned(dates: PersonaDate[], reply: string, now: Date): PersonaDate[] {
  return dates.map((d) => {
    if (d.kind !== 'yearly' || yearlyOn(d, now.getFullYear()).getTime() !== startOfDay(now).getTime()) return d;
    const word = d.title.includes('生日') ? '生日' : '纪念日';
    return reply.includes(word) ? { ...d, doneYear: now.getFullYear() } : d;
  });
}

export function formatWhen(at: Date, now: Date): string {
  const days = Math.round((startOfDay(at).getTime() - startOfDay(now).getTime()) / DAY);
  const day =
    { [-1]: '昨天', 0: '今天', 1: '明天', 2: '后天' }[days] ??
    `${at.getFullYear() === now.getFullYear() ? '' : `${at.getFullYear()} 年 `}${at.getMonth() + 1} 月 ${at.getDate()} 日`;
  return `${day} ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`;
}

export function describeDate(d: PersonaDate, now: Date): string {
  if (d.kind === 'yearly') return `每年 ${d.month} 月 ${d.day} 日「${d.title}」`;
  const at = new Date(d.at!);
  const time = `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`;
  if (d.repeat === 'daily') return `每天 ${time}「${d.title}」`;
  if (d.repeat === 'weekly') return `每周${'日一二三四五六'[at.getDay()]} ${time}「${d.title}」`;
  return `${formatWhen(at, now)}「${d.title}」`;
}

const PROBLEM_HINT: Record<DateProblem, string> = {
  'no-time': '对方想让你到时候提醒，但没说清时间，还没记下。顺口问一句具体几点；要是对方只是随口一说就算了',
  past: '对方让你提醒的时间已经过去了，没有记下。自然地说一声，问要不要换个时间',
  repeat: '对方想要的重复方式你记不了：只能记一次性的、每天的或每周几的。照实说，问要不要换一种',
  lunar: '对方说的是农历日子，你只会按公历记，还没记下。问一下今年对应公历几月几号',
  which: '对方想取消某个提醒，但不确定是哪一个，还没取消。问清楚是哪件事',
  'skip-once': '对方只想跳过这一次重复提醒，你做不到只跳过一次，提醒还在。照实说，也可以在资料库的「日子」里改',
};

/** 给模型的说明：刚记下什么、今天和这几天是什么日子、对方问起时答应过哪些提醒 */
export function buildDatesDirective(captured: CapturedDates, userText: string, now: Date): string {
  const lines: string[] = [];
  const today = startOfDay(now).getTime();
  for (const d of captured.added) {
    lines.push(
      d.kind === 'reminder'
        ? `- 你刚记下：${describeDate(d, now)}。自然地答应一声，说清是什么时候。到点会真的由你发消息过去，所以别说自己不能主动提醒，也别叫对方另设闹钟`
        : `- 你刚记下：${describeDate(d, now)}。自然地答应一声，别说自己做不到`
    );
  }
  for (const d of captured.removed) lines.push(`- 你刚取消了提醒「${d.title}」，自然地应一声`);
  if (captured.problem) lines.push(`- ${PROBLEM_HINT[captured.problem]}`);

  for (const d of captured.dates) {
    if (d.kind !== 'yearly') continue;
    const days = Math.round((nextOccurrence(d, now)!.getTime() - today) / DAY);
    if (days === 0) lines.push(`- 今天是对方说过的「${d.title}」`);
    else if (days <= UPCOMING_DAYS) lines.push(`- 还有 ${days} 天是对方说过的「${d.title}」，合适的时候可以提一句`);
  }
  if (/提醒|闹钟|生日|纪念日|什么日子/.test(userText) && captured.added.length === 0) {
    const known = captured.dates.filter((d) => !d.doneAt).slice(0, 8);
    if (known.length > 0) lines.push(`- 你记着的日子和提醒：${known.map((d) => describeDate(d, now)).join('；')}`);
  }
  return lines.length > 0 ? ['## 你记着的日子', ...lines, '- 「我的生日」指对方的生日，「TA 的生日」指你自己的生日'].join('\n') : '';
}

/** 校验界面提交的内容；不合法返回说明 */
export function parseDateInput(value: unknown, now: Date): Pick<PersonaDate, 'kind' | 'title' | 'at' | 'repeat' | 'month' | 'day'> | string {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const title = typeof v.title === 'string' ? v.title.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX) : '';
  if (!title) return '请写上是什么事';
  if (v.kind === 'yearly') {
    const month = Number(v.month);
    const day = Number(v.day);
    if (!Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1) return '请选择几月几号';
    if (new Date(2028, month - 1, day).getMonth() !== month - 1) return '没有这一天';
    return { kind: 'yearly', title, month, day };
  }
  if (v.kind !== 'reminder') return '类型不对';
  const at = new Date(typeof v.at === 'string' ? v.at : NaN);
  if (Number.isNaN(at.getTime())) return '请选择时间';
  if (at <= now) return '这个时间已经过去了';
  const repeat = v.repeat === 'daily' || v.repeat === 'weekly' ? v.repeat : undefined;
  return { kind: 'reminder', title, at: at.toISOString(), ...(repeat ? { repeat } : {}) };
}
