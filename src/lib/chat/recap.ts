import { historyHit, searchHistory, type HistoryHit } from '@/lib/chat/history-query';
import { CATCHPHRASE_STOPWORDS } from '@/lib/persona/corpus/catchphrase';
import type { MemoryItem } from '@/lib/persona/memory-items';
import type { ConversationMessage } from '@/lib/storage/types';

/** 相处回顾：一个月里你和 TA 聊了什么。全部在本机统计，不调用模型。纯函数，不碰存储 */

export interface MonthRecap {
  /** 如 2026-12 */
  month: string;
  /** 这个月有几天、1 号是星期几（0 = 周日），画日历用 */
  daysInMonth: number;
  firstWeekday: number;
  /** 每天你说了几句，下标 0 是 1 号 */
  perDay: number[];
  /** 你开过口的天数 */
  activeDays: number;
  /** 最长连着聊了几天（只算这个月内） */
  streak: number;
  mine: number;
  theirs: number;
  topics: Array<{ word: string; count: number }>;
  favorites: HistoryHit[];
  photos: HistoryHit[];
  photoTotal: number;
  memories: Array<{ text: string; quote?: string }>;
}

const FAVORITES_MAX = 20;
const PHOTOS_MAX = 24;
const MEMORIES_MAX = 20;
const TOPICS_MAX = 8;
/** 至少在几句话里提到才算「常聊」 */
const TOPIC_MIN = 3;

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const pad = (n: number) => String(n).padStart(2, '0');
const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

export const isMonth = (value: unknown): value is string => typeof value === 'string' && MONTH_RE.test(value);

function timeOf(m: ConversationMessage): Date | null {
  const at = new Date(m.timestamp);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** 你说过话的月份，新的在前 */
export function recapMonths(all: ConversationMessage[]): string[] {
  const months = new Set<string>();
  for (const m of all) {
    const at = m.role === 'user' ? timeOf(m) : null;
    if (at) months.add(monthKey(at));
  }
  return [...months].sort().reverse();
}

/** 说明不了在聊什么的词；口头禅那份停用词之外再补一些 */
const NOT_TOPIC = new Set(
  (
    '下个月 上个月 这个月 下周 上周 这周 周末 周一 周二 周三 周四 周五 周六 周日 星期 早上 上午 中午 下午 晚上 半夜 凌晨 刚刚 刚才 以前 之前 之后 以后 后来 最近 平时 ' +
    '今晚 明早 昨晚 今早 后天 前天 每天 有时 有时候 一会 一会儿 马上 终于 突然 忽然 一直 总是 经常 从来 已经 正在 ' +
    '感觉 好像 似乎 其实 真的 确实 当然 反正 不过 只是 只有 只要 虽然 或者 以及 并且 于是 甚至 尤其 特别 非常 比较 有些 一些 所有 全部 大概 差不多 ' +
    '喜欢 想要 希望 打算 准备 开始 结束 继续 需要 必须 能够 不能 不用 不想 不行 不错 不过 没事 没什么 没关系 算了 好吧 好像 行吧 ' +
    '事情 地方 问题 样子 办法 时间 别人 大家 人家 有人 哪个 哪些 哪儿 这儿 那儿 这种 那种 这些 那些 那边 这边 ' +
    '谢谢 晚安 早安 你好 哈哈 哈哈哈 嘿嘿 嘻嘻 呜呜 好多 好久 很多 许多 不知 不知道 告诉 听说 说话 聊天 觉得 以为 记得 忘了 ' +
    '两个 三个 几个 一次 两次 第一 第二 一点儿 有点儿 起床 发送 一张 群主 the and you that this for but not are was have with just what'
  ).split(/\s+/)
);

/** 常聊什么：只看你说的话，一条消息里同一个词只算一次 */
export function recapTopics(texts: string[], exclude: string[] = []): MonthRecap['topics'] {
  const skip = new Set(exclude.flatMap((n) => [n, ...n.split(/\s+/)]).map((n) => n.toLowerCase()));
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  const counts = new Map<string, number>();
  for (const text of texts) {
    const clean = text.replace(/https?:\/\/\S+/g, ' ').replace(/\[[^\]]*\]/g, ' ');
    const words = new Set<string>();
    for (const { segment, isWordLike } of segmenter.segment(clean)) {
      const word = segment.toLowerCase();
      if (!isWordLike || !(/^[\u4e00-\u9fff]{2,}$/.test(word) || /^[a-z][a-z0-9+#.-]{2,}$/.test(word))) continue;
      // 「跑了」「好的」这类切出来的半句话
      if (/^[了的不没很]|[了的着过吗呢吧啊呀]$/.test(word) || /^(.)\1+$/.test(word)) continue;
      if (NOT_TOPIC.has(word) || CATCHPHRASE_STOPWORDS.has(word) || skip.has(word)) continue;
      words.add(word);
    }
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts]
    .filter(([, count]) => count >= TOPIC_MIN)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
    .slice(0, TOPICS_MAX)
    .map(([word, count]) => ({ word, count }));
}

/** 记忆行首的日期标签，如 2026/12/26 */
function memoryMonth(label?: string): string {
  const m = label?.match(/(\d{4})[-/.年](\d{1,2})/);
  return m ? `${m[1]}-${pad(Number(m[2]))}` : '';
}

export function buildMonthRecap(input: {
  month: string;
  all: ConversationMessage[];
  memories: MemoryItem[];
  name: string;
}): MonthRecap {
  const [, y, mo] = input.month.match(MONTH_RE)!;
  const start = new Date(Number(y), Number(mo) - 1, 1);
  const end = new Date(Number(y), Number(mo), 1);
  const daysInMonth = new Date(Number(y), Number(mo), 0).getDate();
  const inMonth = input.all.filter((m) => {
    const at = timeOf(m);
    return Boolean(at && at >= start && at < end && !m.systemTip);
  });
  const mine = inMonth.filter((m) => m.role === 'user');

  const perDay = Array.from({ length: daysInMonth }, () => 0);
  for (const m of mine) perDay[timeOf(m)!.getDate() - 1] += 1;
  let streak = 0;
  let run = 0;
  for (const n of perDay) {
    run = n > 0 ? run + 1 : 0;
    streak = Math.max(streak, run);
  }

  const photos = searchHistory(inMonth, { title: input.name, photosOnly: true, limit: PHOTOS_MAX });
  return {
    month: input.month,
    daysInMonth,
    firstWeekday: start.getDay(),
    perDay,
    activeDays: perDay.filter((n) => n > 0).length,
    streak,
    mine: mine.length,
    theirs: inMonth.length - mine.length,
    topics: recapTopics(mine.map((m) => m.content || ''), [input.name]),
    favorites: inMonth.filter((m) => m.favoritedAt).slice(-FAVORITES_MAX).map((m) => historyHit(m, input.name)),
    photos: photos.hits,
    photoTotal: photos.total,
    memories: input.memories
      .filter((i) => memoryMonth(i.label) === input.month)
      .slice(-MEMORIES_MAX)
      .map((i) => ({ text: i.text, ...(i.source ? { quote: i.source.quote } : {}) })),
  };
}
