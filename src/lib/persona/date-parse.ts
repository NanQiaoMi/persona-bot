/**
 * 从口语里读出日期和钟点（「下周三下午 3 点」「1 月 15 号」「月底」）。
 * 纯函数：所有「现在」都由 now 传入，按本地时间计算。拿不准就返回 null，不猜。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** 没带年份的日期如果刚过去不久，多半是在说已经发生的事，不当成明年 */
const RECENT_PAST_DAYS = 60;
const NUM = '(\\d{1,2}|[一二两三四五六七八九十]{1,3})';
const WEEKDAY_TO_JS_DAY: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
const CN_DIGIT: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

const MONTH_DAY_RE = new RegExp(`(今年|明年)?${NUM}月(?:份)?(?:${NUM}[号日]?|(底))`);
/** 「3 号线」「2 号楼」不是日期 */
const DAY_RE = new RegExp(`(?<![\\d一二三四五六七八九十])${NUM}[号日](?![线楼店院门馆厅机桌座码位球台])`);
const CLOCK_RE = new RegExp(
  `(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|今早|明早|今晚|明晚)?(?:的)?(?<![\\d一二三四五六七八九十.])(?:(\\d{1,2})[:：](\\d{2})|${NUM}点(?!建议|意见|要求|原因|理由|问题|想法|\\d*[个条])(钟|整|半|[一三]刻|\\d{1,2}分?)?)`
);

export interface SpokenDateTime {
  /** 当天 0 点（本地时间） */
  day: Date;
  /** 说了钟点才有；可能大于 24，表示「晚上 1 点」这类已过零点的时间 */
  clock?: { hour: number; minute: number };
}

function toNumber(raw: string): number {
  if (/^\d+$/.test(raw)) return Number(raw);
  const ten = raw.indexOf('十');
  if (ten < 0) return raw.length === 1 ? (CN_DIGIT[raw] ?? NaN) : NaN;
  const head = raw.slice(0, ten);
  const tail = raw.slice(ten + 1);
  return (head ? (CN_DIGIT[head] ?? NaN) : 1) * 10 + (tail ? (CN_DIGIT[tail] ?? NaN) : 0);
}

/** 不存在的日期（如平年的 2 月 29 日）返回 null */
function validDate(year: number, month: number, day: number): Date | null {
  const d = new Date(year, month, day);
  return d.getMonth() === ((month % 12) + 12) % 12 && d.getDate() === day ? d : null;
}

function resolveDay(text: string, now: Date): Date | null {
  const year = now.getFullYear();
  const month = now.getMonth();
  const today = new Date(year, month, now.getDate());
  const plus = (n: number) => new Date(year, month, now.getDate() + n);
  const endOfMonth = (offset: number) => new Date(year, month + offset + 1, 0);

  let m = text.match(MONTH_DAY_RE);
  if (m) {
    const mon = toNumber(m[2]);
    if (!(mon >= 1 && mon <= 12)) return null;
    const pick = (y: number) => (m![4] ? new Date(y, mon, 0) : validDate(y, mon - 1, toNumber(m![3])));
    if (m[1]) return pick(m[1] === '明年' ? year + 1 : year);
    const thisYear = pick(year);
    if (thisYear && thisYear >= today) return thisYear;
    if (thisYear && today.getTime() - thisYear.getTime() < RECENT_PAST_DAYS * DAY_MS) return null;
    return pick(year + 1);
  }

  const nextMonth = /下个月|下月/.test(text);
  m = text.match(DAY_RE);
  if (m) {
    const day = toNumber(m[1]);
    if (!(day >= 1 && day <= 31)) return null;
    if (nextMonth) return validDate(year, month + 1, day);
    const current = validDate(year, month, day);
    if (current && current >= today) return current;
    if (/[这本](?:个)?月/.test(text)) return null;
    // 「31 号」遇到小月就顺延到下一个有 31 号的月份
    return validDate(year, month + 1, day) ?? validDate(year, month + 2, day);
  }

  m = text.match(new RegExp(`${NUM}(天|周|个?星期|个?礼拜)(?:之|以)?后`));
  if (m) {
    const n = toNumber(m[1]);
    return n > 0 ? plus(n * (m[2] === '天' ? 1 : 7)) : null;
  }

  const sinceMonday = (now.getDay() + 6) % 7;
  const nextWeek = (jsDay: number) => plus(7 - sinceMonday + ((jsDay + 6) % 7));
  m = text.match(/下(?:个)?(?:周|星期|礼拜)([一二三四五六日天末])/);
  if (m) return nextWeek(m[1] === '末' ? 6 : WEEKDAY_TO_JS_DAY[m[1]]);
  if (/下(?:个)?(?:周|星期|礼拜)/.test(text)) return plus(7);
  // 只说了「下个月」不知道哪天，按月末算，免得事情还没发生就追问
  if (nextMonth) return /初/.test(text) ? new Date(year, month + 1, 5) : endOfMonth(1);
  if (/月底|月末/.test(text)) return endOfMonth(0);
  if (/年底|年末/.test(text)) return new Date(year, 11, 31);
  if (/大后天/.test(text)) return plus(3);
  if (/后天/.test(text)) return plus(2);
  if (/明天|明早|明晚|明儿/.test(text)) return plus(1);
  m = text.match(/(?:周|星期|礼拜)([一二三四五六日天])/);
  // 今天就是周三时说「周三」，指下周三
  if (m) return plus((WEEKDAY_TO_JS_DAY[m[1]] - now.getDay() + 7) % 7 || 7);
  if (/周末/.test(text)) return plus((6 - now.getDay() + 7) % 7);
  if (/今天|今晚|今早|今儿|晚上|下午/.test(text)) return today;
  return null;
}

function resolveClock(text: string): { hour: number; minute: number; exact: boolean } | null {
  const m = text.match(CLOCK_RE);
  if (!m) return null;
  const [, , h24, m24, spoken, tail] = m;
  // 「今晚」「明天下午…3 点」：时段词不一定紧挨着数字
  const period = m[1] ?? text.match(/凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|今早|明早|今晚|明晚/)?.[0];
  // 「一点都不想去」「早一点」不是钟点
  if (spoken === '一' && !m[1] && !/^(钟|整|半|.刻)/.test(tail ?? '')) return null;

  let hour = toNumber(h24 ?? spoken);
  let minute = m24 ? Number(m24) : 0;
  if (tail === '半') minute = 30;
  else if (tail?.endsWith('刻')) minute = tail[0] === '三' ? 45 : 15;
  else if (tail && /^\d/.test(tail)) minute = parseInt(tail, 10);
  if (!(hour >= 0 && hour <= 24) || minute > 59) return null;

  if (period && hour <= 12) {
    if (/下午|傍晚/.test(period)) hour = hour === 12 ? 12 : hour + 12;
    else if (/晚|夜/.test(period)) hour = hour === 12 ? 24 : hour <= 4 ? hour + 24 : hour + 12;
    else if (period === '中午') hour = hour <= 3 ? hour + 12 : hour;
    else if (hour === 12) hour = period === '凌晨' ? 0 : 12;
    return { hour, minute, exact: true };
  }
  return { hour, minute, exact: hour > 12 || hour === 0 || h24?.length === 2 };
}

export function parseSpokenDateTime(text: string, now: Date): SpokenDateTime | null {
  const compact = text.replace(/\s+/g, '');
  const clock = resolveClock(compact);
  const day = resolveDay(compact, now);
  if (!clock) return day && { day };

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let { hour } = clock;
  if (!clock.exact) {
    const isToday = !day || day.getTime() === today.getTime();
    const passed = hour * 60 + clock.minute <= now.getHours() * 60 + now.getMinutes();
    // 没说上午下午：今天的取还没到的那个，其他日子 1~6 点按下午算
    if (hour < 12 && (isToday ? passed : hour <= 6)) hour += 12;
  }
  return { day: day ?? today, clock: { hour, minute: clock.minute } };
}

/** 「10 分钟后」「半小时后」「过两个小时」：直接给出那个时刻 */
const OFFSET_RE = new RegExp(`(?:过)?(?:${NUM}|(半))个?(半)?(分钟|小时|钟头)(?:之|以)?后|过(?:${NUM}|(半))个?(半)?(分钟|小时|钟头)`);

export function parseTimeOffset(text: string, now: Date): Date | null {
  const m = text.replace(/\s+/g, '').match(OFFSET_RE);
  if (!m) return null;
  const [num, half, plusHalf, unit] = m[4] ? m.slice(1, 5) : m.slice(5, 9);
  const amount = (half ? 0.5 : toNumber(num)) + (plusHalf ? 0.5 : 0);
  if (!(amount > 0)) return null;
  return new Date(now.getTime() + amount * (unit === '分钟' ? 1 : 60) * 60_000);
}

/** 只要几月几号，不管今年过没过（生日、纪念日用）；允许 2 月 29 日 */
export function parseMonthDay(text: string): { month: number; day: number } | null {
  const m = text.replace(/\s+/g, '').match(MONTH_DAY_RE);
  if (!m || m[4]) return null;
  const month = toNumber(m[2]);
  const day = toNumber(m[3]);
  return month >= 1 && month <= 12 && validDate(2028, month - 1, day) ? { month, day } : null;
}

const TIME_WORDS: RegExp[] = [
  new RegExp(OFFSET_RE, 'g'),
  /(?:\d{4}年)/g,
  new RegExp(MONTH_DAY_RE, 'g'),
  /下个?月初?|月[底末]|年[底末]/g,
  new RegExp(DAY_RE, 'g'),
  new RegExp(`${NUM}(?:天|周|个?星期|个?礼拜)(?:之|以)?后`, 'g'),
  /每?(?:下个?|这个?|本)?(?:周|星期|礼拜)[一二三四五六日天末]/g,
  new RegExp(CLOCK_RE, 'g'),
  /大后天|后天|明[天早晚儿]|今[天早晚儿]|每天|每日|天天|每[周年月]/g,
  /凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里/g,
];

/** 去掉句子里的时间说法，剩下要做的事 */
export function stripTimeWords(text: string): string {
  return TIME_WORDS.reduce((s, re) => s.replace(re, ''), text.replace(/\s+/g, ''));
}
