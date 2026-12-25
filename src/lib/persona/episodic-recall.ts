/**
 * 往事检索：你提到以前的事时，从这个角色自己的完整聊天记录里找出相关的几段原话，带日期交给模型。
 * 纯本机关键词匹配，不调用模型。最近几条本来就会发给模型，不重复查。
 */
import { photoText } from '@/lib/chat/photo-text';
import { SYNONYM_CLUSTERS } from '@/lib/persona/memory-retrieval';
import type { ConversationMessage } from '@/lib/storage/types';

const DAY_MS = 86_400_000;
const MAX_EPISODES = 3;
const LINE_LIMIT = 90;
/** 命中的那句前后各带几条，看得出当时在说什么 */
const BEFORE = 1;
const AFTER = 2;
/** 一段里两条消息隔太久就不算同一段对话 */
const EPISODE_GAP_MS = 6 * 60 * 60 * 1000;

/** 明确在问以前的事 */
const CUE =
  /记得|记不记得|忘了吗|来着|上次|上回|那次|那回|之前|以前|从前|当时|当初|曾经|小时候|说过|讲过|提过|聊过|告诉过|答应过|约好|昨天|昨晚|前天|上周|上星期|上个?月|去年|前年/;

/** 问句骨架与提示词：不是要找的内容，先去掉 */
const NOISE = new RegExp(
  [
    '还?记不?记得', '有没有', '是不是', '知不知道', '你?还?记得', '忘了', '知道', '来着', '上次', '上回', '那次', '那回', '之前', '以前', '从前',
    '当时', '当初', '曾经', '说过', '讲过', '提过', '聊过', '告诉过?', '答应过?', '约好了?', '跟你[说讲提]', '和你[说讲提]', '昨天', '昨晚', '前天',
    '上周', '上星期', '上个?月', '去年', '前年', '\\d{1,2}月份?', '什么', '怎么', '为什么', '哪[里家个座部天次本儿些]?', '多少', '几[次点个号]?', '[谁啥]',
    '干嘛', '名字', '我们', '你们', '他们', '自己', '一起', '那个', '这个', '那[把只本件]', '事情?', '时候', '结果', '后来', '然后', '应该', '真的',
    '[我你他她它的了吗呢吧啊呀哦嘛么是在有过得着就都也还和跟与说讲提叫去到要会让给把被不没]',
  ].join('|'),
  'g'
);

/** 话里说到照片；是不是在找以前那张，还要看有没有「上次」「那张」 */
const PHOTO_WORD = /照片|图片|相片|[张幅]|[拍发]过?(给你)?的图/;
const THAT_PHOTO = /那[张幅]/;
/** 找照片时这些字不说明拍了什么 */
const PHOTO_NOISE = /照片|图片|相片|那?[张幅]|里面?|上面|[图拍发看吧嘿诶]/g;

/** 按那句描述找照片：你说到的字在描述里出现得越多、越少见越靠前。没说拍了什么就给最近几张 */
function findPhotos(pool: ConversationMessage[], query: string): Array<{ idx: number; score: number }> {
  const photos = pool.flatMap((m, idx) => (m.imageUrl && m.photoNote ? [{ idx, text: photoText(m).toLowerCase() }] : []));
  if (photos.length === 0) return [];
  const words = query.toLowerCase().replace(PHOTO_NOISE, ' ').replace(NOISE, ' ').match(/[一-鿿]+|[a-z0-9]+/g) ?? [];
  const terms = new Set<string>();
  let size = 0;
  for (const w of words) {
    if (/^[a-z0-9]/.test(w)) terms.add(w);
    else for (let i = 0; i < w.length; i += 1) for (const n of [1, 2]) if (i + n <= w.length) terms.add(w.slice(i, i + n));
    size += /^[a-z0-9]/.test(w) ? 1 : w.length;
  }
  if (size === 0) return photos.map(({ idx }) => ({ idx, score: 1 }));
  const df = new Map([...terms].map((t) => [t, photos.filter((p) => p.text.includes(t)).length]));
  return photos.flatMap(({ idx, text }) => {
    const hit = [...terms].filter((t) => text.includes(t));
    const covered = hit.filter((t) => t.length === 1 || /^[a-z0-9]/.test(t)).length / size;
    if (covered < 0.3) return [];
    return [{ idx, score: hit.reduce((n, t) => n + t.length * Math.log(1 + photos.length / df.get(t)!), 0) }];
  });
}

export interface RecallEpisode {
  messages: ConversationMessage[];
  score: number;
}

/** 值不值得去翻完整记录：没在问以前、也没说出什么具体内容（「在干嘛」）时不必读盘 */
export function worthRecalling(query: string, quotedId?: string): boolean {
  return Boolean(quotedId) || CUE.test(query) || THAT_PHOTO.test(query) || queryTerms(query).length >= 3;
}

export interface RecallResult {
  /** 你是不是在明确地问以前的事 */
  asked: boolean;
  episodes: RecallEpisode[];
}

/** 话里提到的时间段；没提到返回 null */
export function mentionedRange(text: string, now: Date): { from: number; to: number } | null {
  const y = now.getFullYear();
  const m = now.getMonth();
  const today = new Date(y, m, now.getDate()).getTime();
  const range = (from: Date | number, to: Date | number) => ({ from: Number(from), to: Number(to) });
  if (/昨天|昨晚/.test(text)) return range(new Date(y, m, now.getDate() - 1), today + 5 * 3_600_000);
  if (/前天/.test(text)) return range(new Date(y, m, now.getDate() - 2), new Date(y, m, now.getDate() - 1));
  if (/上周|上星期|上个星期/.test(text)) {
    const monday = now.getDate() - ((now.getDay() + 6) % 7);
    return range(new Date(y, m, monday - 7), new Date(y, m, monday));
  }
  if (/上个?月(?!份)/.test(text)) return range(new Date(y, m - 1, 1), new Date(y, m, 1));
  const month = /(?:^|[^\d个])(\d{1,2})月/.exec(text);
  if (month && Number(month[1]) >= 1 && Number(month[1]) <= 12) {
    const mm = Number(month[1]) - 1;
    const yy = /去年/.test(text) || mm > m ? y - 1 : y;
    return range(new Date(yy, mm, 1), new Date(yy, mm + 1, 1));
  }
  if (/去年/.test(text)) return range(new Date(y - 1, 0, 1), new Date(y, 0, 1));
  if (/前年/.test(text)) return range(new Date(y - 2, 0, 1), new Date(y - 1, 0, 1));
  return null;
}

interface Term {
  text: string;
  /** 在问句里的位置，用来算「问句被覆盖了多少」；同义词没有位置 */
  at: number | null;
  weight: number;
}

function queryTerms(query: string): { terms: Term[]; length: number } {
  const terms = new Map<string, Term>();
  const add = (t: Term) => {
    const old = terms.get(t.text);
    if (!old || old.weight < t.weight) terms.set(t.text, t);
  };
  let offset = 0;
  const rest = query.toLowerCase().replace(NOISE, ' ');
  for (const run of rest.match(/[一-鿿]+|[a-z0-9][a-z0-9_-]*/g) || []) {
    if (/^[a-z0-9]/.test(run) || run.length === 1) add({ text: run, at: offset, weight: run.length === 1 ? 0.5 : 1 });
    else for (let i = 0; i + 1 < run.length; i += 1) add({ text: run.slice(i, i + 2), at: offset + i, weight: 1 });
    offset += run.length;
  }
  for (const cluster of SYNONYM_CLUSTERS) {
    if (!cluster.some((w) => w.length > 1 && query.includes(w))) continue;
    for (const w of cluster) if (w.length > 1) add({ text: w, at: null, weight: 0.6 });
  }
  return { terms: [...terms.values()], length: offset };
}

const QUESTION = /[?？]\s*$|吗|什么|来着|哪[里家个]|谁/;

/**
 * 找出相关的几段往事。
 * all 是完整记录（按先后），skipLast 条是最近的、模型本来就看得到的。
 */
export function recallEpisodes(
  all: ConversationMessage[],
  query: string,
  options: { skipLast: number; now?: Date; quotedId?: string }
): RecallResult {
  const now = options.now ?? new Date();
  // 照片按「描述 + 你当时说的话」来找，也这样写给模型
  const pool = all
    .slice(0, Math.max(0, all.length - options.skipLast))
    .map((m) => (m.photoNote ? { ...m, content: photoText(m) } : m));
  const asked = CUE.test(query);
  const quotedIdx = options.quotedId ? pool.findIndex((m) => m.id === options.quotedId) : -1;
  const picked: Array<{ idx: number; score: number }> = [];
  // 引用了一句很早以前的话：直接带上它的前后文
  if (quotedIdx !== -1) picked.push({ idx: quotedIdx, score: Infinity });

  const range = mentionedRange(query, now);
  const { terms, length } = queryTerms(query);
  const photos = THAT_PHOTO.test(query) || (asked && PHOTO_WORD.test(query)) ? findPhotos(pool, query) : [];
  if (photos.length > 0) {
    // 问的是照片就只给照片，不拿提到同一个词的闲聊凑数
    for (const p of photos) {
      const at = Date.parse(pool[p.idx].timestamp);
      picked.push({ ...p, score: p.score * (range && at >= range.from && at < range.to ? 3 : 1) });
    }
  } else if (pool.length > 0 && terms.length > 0) {
    const texts = pool.map((m) => (m.content || '').toLowerCase());
    const hits = terms.map((t) => {
      const list: number[] = [];
      for (let i = 0; i < texts.length; i += 1) if (texts[i].includes(t.text)) list.push(i);
      return list;
    });
    const found = new Map<number, { score: number; covered: Set<number>; rare: number; synonym: boolean }>();
    terms.forEach((t, k) => {
      const df = hits[k].length;
      if (df === 0) return;
      const idf = Math.log(1 + pool.length / df);
      // 出现在 1% 以内的消息里才算「有辨识度」
      const rare = df <= Math.max(3, pool.length * 0.01);
      for (const i of hits[k]) {
        const f = found.get(i) ?? { score: 0, covered: new Set<number>(), rare: 0, synonym: false };
        f.score += idf * t.weight;
        if (t.at === null) f.synonym = true;
        else for (let c = 0; c < t.text.length; c += 1) f.covered.add(t.at + c);
        if (rare) f.rare += 1;
        found.set(i, f);
      }
    });
    for (const [idx, f] of found) {
      const inRange = range && Date.parse(pool[idx].timestamp) >= range.from && Date.parse(pool[idx].timestamp) < range.to;
      const coverage = length > 0 ? f.covered.size / length : 0;
      const enough = asked
        ? f.rare > 0 && (coverage >= 0.4 || f.synonym || Boolean(inRange))
        : f.rare >= 2 && coverage >= 0.6;
      if (!enough) continue;
      const isQuestion = QUESTION.test(pool[idx].content);
      picked.push({ idx, score: f.score * (1 + coverage) * (inRange ? 2 : 1) * (isQuestion ? 0.5 : 1) });
    }
  }
  // 只说了时间没说是什么事（「昨天我们聊了什么」）：给那段时间里说得最具体的几句
  if (picked.length === 0 && asked && range && length <= 2) {
    pool.forEach((m, idx) => {
      const at = Date.parse(m.timestamp);
      if (m.role === 'user' && at >= range.from && at < range.to) picked.push({ idx, score: Math.min(80, m.content.length) });
    });
  }

  picked.sort((x, y) => y.score - x.score || y.idx - x.idx);
  const best = picked.find((p) => Number.isFinite(p.score))?.score ?? 0;
  const episodes: Array<RecallEpisode & { from: number; to: number }> = [];
  for (const p of picked) {
    if (episodes.length >= MAX_EPISODES) break;
    // 明显不如第一名的不凑数
    if (p.score < best * 0.5) break;
    const from = Math.max(0, p.idx - BEFORE);
    const to = Math.min(pool.length - 1, p.idx + AFTER);
    if (episodes.some((e) => from <= e.to && to >= e.from)) continue;
    const at = Date.parse(pool[p.idx].timestamp);
    const messages = pool
      .slice(from, to + 1)
      .filter((m) => m.content?.trim() && !(Math.abs(Date.parse(m.timestamp) - at) > EPISODE_GAP_MS));
    episodes.push({ messages, score: p.score, from, to });
  }
  episodes.sort((x, y) => x.from - y.from);
  return { asked, episodes: episodes.map(({ messages, score }) => ({ messages, score })) };
}

function agoLabel(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '日期不详';
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(at)) / DAY_MS);
  const ago = days <= 0 ? '今天' : days === 1 ? '昨天' : days < 60 ? `${days} 天前` : `约 ${Math.round(days / 30)} 个月前`;
  return `${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日，${ago}`;
}

const clip = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > LINE_LIMIT ? `${t.slice(0, LINE_LIMIT)}…` : t;
};

/** 组装成提示词；没在问以前、也没找到相关往事时为空 */
export function buildRecallDirective(
  result: RecallResult,
  /** 角色名；群里各说各的，以消息自带的名字为准 */
  personaName: string,
  now: Date = new Date(),
  userLabel = '对方'
): string {
  if (result.episodes.length > 0) {
    return [
      '## 你想起来的往事（以前聊天的原话，按时间先后）',
      ...result.episodes.map((e) =>
        [
          `【${agoLabel(e.messages[0]?.timestamp ?? '', now)}】`,
          ...e.messages.map((m) => `${m.role === 'user' ? userLabel : m.fromBot?.name || personaName}：${clip(m.content)}`),
        ].join('\n')
      ),
      '- 这些是真实发生过的对话，只在和对方现在说的有关时自然提起，不要整段复述；无关就当没看见。',
      '- 细节以原话为准。原话里没有的就说记不清了，不要自己补。',
    ].join('\n');
  }
  if (!result.asked) return '';
  return [
    '## 关于以前的事',
    '- 对方像是在说以前的事，但你一时想不起来聊过这个。',
    '- 如果上面的记忆和后面最近的对话里也没有，就按你的性格老实说想不起来，或让对方提醒一下；不要编造细节，也不要顺着假装记得。',
    '- 也可能是对方说过、你忘了：别一口咬定「你没说过」，也别说「没翻到记录」这种不像真人的话。',
  ].join('\n');
}
