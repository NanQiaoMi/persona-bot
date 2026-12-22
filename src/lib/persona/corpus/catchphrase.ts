import type { CorpusPhrase } from './types';
import { CORPUS_CATCHPHRASES_CAP } from './types';

/**
 * 口头禅提取：不是「谁都会说的高频词」，而是 TA 比你明显更爱说的话。
 * - 2~4 字片段（按消息计数，一条消息里重复只算一次），TA 至少说过 5 次
 * - 「你」的样本够多时，要求 TA 的使用率 ≥ 你的 2 倍；样本太少时只靠停用词表过滤
 * - 整句很短的高频回复（「ok」「哈哈哈哈」「好滴」）单独统计
 * - 笑声归一：哈哈 / 哈哈哈哈 视为同一种，但保留 TA 最常用的长度
 */

const MIN_COUNT = 5;
const MIN_RATIO = 2;
/** 「你」至少要有这么多条文本发言，才做相对频率比较 */
const MIN_SELF_SAMPLES = 30;

/** 谁都会说、不能算口头禅的中文高频词 */
export const CATCHPHRASE_STOPWORDS = new Set<string>([
  '我觉得', '觉得', '可以', '好的', '什么', '怎么', '这个', '那个', '就是', '但是', '因为', '所以',
  '然后', '没有', '知道', '现在', '今天', '明天', '昨天', '时候', '一下', '一个', '不是', '还是',
  '已经', '我们', '你们', '他们', '她们', '自己', '我的', '你的', '他的', '她的', '是不是', '有没有',
  '这样', '那样', '为什么', '怎么了', '还有', '而且', '如果', '的话', '一起', '我也', '你也', '我在',
  '你在', '在吗', '我要', '你要', '我是', '你是', '不要', '不会', '可能', '应该', '这么', '那么',
  '多少', '哪里', '那里', '这里', '东西', '有点', '一点', '一样', '出来', '起来', '回来', '过来',
  '看看', '我们去', '一下子', '了吗', '了吧', '的吗', '是的', '对的', '好了', '去了', '来了',
  '吃饭', '睡觉', '上班', '下班', '回家', '图片', '表情', '语音', '视频', '链接', '文件', '撤回',
]);

/** 单字层面的常用字：整段都由这些字组成的片段直接丢掉（「是不是我」「你就是」之类） */
const STOP_CHARS = new Set(
  '的了是我你他她它在有就不也都这那么啊吗呢吧和与很还没要会能说去来到个一上下着过给让把被对人们得地么'.split('')
);

const MEDIA_PLACEHOLDER = /^\[(?:图片|表情|语音|视频|动画表情|链接|文件|位置|名片|红包|转账|Sticker|Photo|Image)\]$/i;

/** 把一串笑声归一成统一的计数键 */
function laughKey(text: string): string | null {
  if (/^[哈]{2,}$/.test(text)) return '哈哈';
  if (/^[hH]{2,}$/.test(text)) return 'hh';
  if (/^[2]{3,}$/.test(text)) return '233';
  if (/^[嘿]{2,}$/.test(text)) return '嘿嘿';
  if (/^[嘻]{2,}$/.test(text)) return '嘻嘻';
  if (/^[呜]{2,}$/.test(text)) return '呜呜';
  return null;
}

/** 按标点、空白、emoji 切成连续的文字段 */
function segments(text: string): string[] {
  return text
    .split(/[\s，。！？、,.!?~～…:：;；"'“”‘’「」『』()（）【】\[\]<>《》/\\|@#￥$%^&*+=_\-—\p{Extended_Pictographic}]+/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

/** 一条消息里出现过的所有 2~4 字片段（已做笑声归一），去重 */
function messageGrams(text: string): Set<string> {
  const grams = new Set<string>();
  for (const segment of segments(text)) {
    // 整段就是笑声：只记一个归一键
    const laugh = laughKey(segment);
    if (laugh) {
      grams.add(laugh);
      continue;
    }
    const chars = Array.from(segment.toLowerCase());
    for (let size = 2; size <= 4; size += 1) {
      for (let i = 0; i + size <= chars.length; i += 1) {
        const gram = chars.slice(i, i + size).join('');
        const gramLaugh = laughKey(gram);
        grams.add(gramLaugh || gram);
      }
    }
  }
  return grams;
}

function isUsefulGram(gram: string): boolean {
  if (CATCHPHRASE_STOPWORDS.has(gram)) return false;
  if (/^\d+$/.test(gram)) return gram === '233';
  const chars = Array.from(gram);
  if (chars.every((char) => STOP_CHARS.has(char))) return false;
  // 以「的/了」开头的片段基本是从句子中间切出来的
  if (/^[的了着过地得]/.test(gram)) return false;
  // 纯英文片段只认完整的短词（ok / hh / emm），不认 「he」「ll」 这种碎片
  if (/^[a-z]+$/.test(gram) && !/^(?:ok|okk|hh|emm+|yes|no|wow|omg|lol|nb|yyds|xswl|awsl|hhh)$/.test(gram)) {
    return false;
  }
  return true;
}

/**
 * 每个片段出现在多少种不同的文字段里（最多数到 3），以及哪些片段本身就是完整的一段。
 * 只出现在同一句话里的片段（反复发的同一句长话被切出来的碎片）不是口头禅。
 */
function gramContexts(texts: string[]): { diversity: Map<string, number>; standalone: Set<string> } {
  const contexts = new Map<string, Set<string>>();
  const standalone = new Set<string>();
  for (const text of texts) {
    for (const segment of segments(text)) {
      const lower = segment.toLowerCase();
      standalone.add(laughKey(lower) || lower);
      for (const gram of messageGrams(segment)) {
        const set = contexts.get(gram) || new Set<string>();
        if (set.size < 3) set.add(lower);
        contexts.set(gram, set);
      }
    }
  }
  const diversity = new Map<string, number>();
  for (const [gram, set] of contexts) diversity.set(gram, set.size);
  return { diversity, standalone };
}

/** 某一侧超过这个比例总是接同一个字，说明片段是从更长的话里切出来的半截 */
const FRAGMENT_NEIGHBOR_RATE = 0.85;

/** 找出切碎的半截话：「你先核一」后面总是「下」，「楚通勤和」前面总是「清」 */
function findFragments(texts: string[], phrases: string[]): Set<string> {
  const stats = new Map(
    phrases.map((phrase) => [phrase, { total: 0, left: new Map<string, number>(), right: new Map<string, number>() }])
  );
  for (const text of texts) {
    for (const segment of segments(text)) {
      const chars = Array.from(segment.toLowerCase());
      for (let size = 2; size <= 4; size += 1) {
        for (let i = 0; i + size <= chars.length; i += 1) {
          const entry = stats.get(chars.slice(i, i + size).join(''));
          if (!entry) continue;
          entry.total += 1;
          const before = chars[i - 1];
          const after = chars[i + size];
          if (before) entry.left.set(before, (entry.left.get(before) || 0) + 1);
          if (after) entry.right.set(after, (entry.right.get(after) || 0) + 1);
        }
      }
    }
  }
  const fragments = new Set<string>();
  for (const [phrase, { total, left, right }] of stats) {
    const top = Math.max(0, ...left.values(), ...right.values());
    if (total > 0 && top / total >= FRAGMENT_NEIGHBOR_RATE) fragments.add(phrase);
  }
  return fragments;
}

function countGrams(texts: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of texts) {
    for (const gram of messageGrams(text)) {
      counts.set(gram, (counts.get(gram) || 0) + 1);
    }
  }
  return counts;
}

/** 统计 TA 笑的时候最常用几个「哈」 */
function preferredLaughForm(texts: string[]): string | null {
  const lengths = new Map<number, number>();
  for (const text of texts) {
    for (const match of text.matchAll(/哈{2,}/g)) {
      const len = Math.min(match[0].length, 8);
      lengths.set(len, (lengths.get(len) || 0) + 1);
    }
  }
  if (lengths.size === 0) return null;
  const [best] = Array.from(lengths.entries()).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return '哈'.repeat(best);
}

function normalizeWhole(text: string): string {
  return text.trim().toLowerCase().replace(/[。.!！~～]+$/u, '');
}

/**
 * @param targetTexts TA 的文本发言
 * @param selfTexts 「你」的文本发言（群聊时可传其他人的发言）
 */
export function extractCatchphrases(targetTexts: string[], selfTexts: string[]): CorpusPhrase[] {
  const target = targetTexts.map((text) => text.trim()).filter((text) => text && !MEDIA_PLACEHOLDER.test(text));
  const self = selfTexts.map((text) => text.trim()).filter((text) => text && !MEDIA_PLACEHOLDER.test(text));
  if (target.length === 0) return [];

  const targetCounts = countGrams(target);
  const selfCounts = countGrams(self);
  const useRatio = self.length >= MIN_SELF_SAMPLES;

  const passesRatio = (phrase: string, count: number, selfCount: number): boolean => {
    if (!useRatio) return true;
    const targetRate = count / target.length;
    const selfRate = (selfCount + 0.5) / self.length;
    return targetRate / selfRate >= MIN_RATIO;
  };

  const { diversity, standalone } = gramContexts(target);
  let candidates: CorpusPhrase[] = [];
  for (const [gram, count] of targetCounts) {
    if (count < MIN_COUNT || !isUsefulGram(gram)) continue;
    if (!standalone.has(gram) && (diversity.get(gram) || 0) < 3) continue;
    if (!passesRatio(gram, count, selfCounts.get(gram) || 0)) continue;
    candidates.push({ phrase: gram, count });
  }

  // 本身就能单独成句的不算碎片
  const fragments = findFragments(
    target,
    candidates.map((candidate) => candidate.phrase).filter((phrase) => !standalone.has(phrase))
  );
  candidates = candidates.filter((candidate) => !fragments.has(candidate.phrase));

  // 去掉被更长片段「包住」的碎片：「不是吧」出现时，「是吧」只要次数差不多就不单列
  candidates.sort((a, b) => b.phrase.length - a.phrase.length);
  const kept: CorpusPhrase[] = [];
  for (const candidate of candidates) {
    const covered = kept.some(
      (longer) => longer.phrase.includes(candidate.phrase) && longer.count >= candidate.count * 0.7
    );
    if (!covered) kept.push(candidate);
  }
  // 反过来：长片段只是短片段的偶发延伸（「笑死我了」5 次 vs「笑死」40 次）时，保留短的
  candidates = kept.filter(
    (longer) =>
      !kept.some(
        (shorter) =>
          shorter !== longer &&
          longer.phrase.includes(shorter.phrase) &&
          shorter.count >= longer.count * 3
      )
  );

  // 整句很短的高频回复（「ok」「好滴」「收到」），即便被 n-gram 覆盖也单独列出
  const wholeCounts = new Map<string, number>();
  for (const text of target) {
    const whole = normalizeWhole(text);
    if (Array.from(whole).length > 6 || Array.from(whole).length < 1) continue;
    const key = laughKey(whole) || whole;
    wholeCounts.set(key, (wholeCounts.get(key) || 0) + 1);
  }
  const selfWhole = new Map<string, number>();
  for (const text of self) {
    const whole = normalizeWhole(text);
    const key = laughKey(whole) || whole;
    selfWhole.set(key, (selfWhole.get(key) || 0) + 1);
  }
  for (const [whole, count] of wholeCounts) {
    if (count < MIN_COUNT || CATCHPHRASE_STOPWORDS.has(whole)) continue;
    if (Array.from(whole).length === 1 && STOP_CHARS.has(whole)) continue;
    if (!passesRatio(whole, count, selfWhole.get(whole) || 0)) continue;
    const existing = candidates.find((candidate) => candidate.phrase === whole);
    if (existing) existing.count = Math.max(existing.count, count);
    else candidates.push({ phrase: whole, count });
  }

  // 整句加进来以后，再去掉基本只出现在某个更长口头禅里的碎片（「你听我说完嘛」里的「听我说完」）
  candidates = candidates.filter(
    (shorter) =>
      !candidates.some(
        (longer) =>
          longer !== shorter &&
          Array.from(longer.phrase).length > Array.from(shorter.phrase).length &&
          longer.phrase.includes(shorter.phrase) &&
          shorter.count <= longer.count * 1.3
      )
  );

  // 笑声用 TA 最习惯的长度展示
  const laughForm = preferredLaughForm(target);
  const result = candidates
    .map((candidate) =>
      candidate.phrase === '哈哈' && laughForm ? { ...candidate, phrase: laughForm } : candidate
    )
    .sort((a, b) => b.count - a.count || b.phrase.length - a.phrase.length);

  const seen = new Set<string>();
  const unique: CorpusPhrase[] = [];
  for (const item of result) {
    if (seen.has(item.phrase)) continue;
    // 同一句长话被滑窗切出的相邻碎片（「我在楼下」「在楼下等」「楼下等你」）次数几乎一样，只留第一个
    if (unique.some((kept) => isSlidingNeighbor(kept, item))) continue;
    seen.add(item.phrase);
    unique.push(item);
    if (unique.length >= CORPUS_CATCHPHRASES_CAP) break;
  }
  return unique;
}

/** 两个次数相近的片段首尾重叠「较短者长度 - 1」个字，说明它们是同一段更长文字的相邻窗口 */
function isSlidingNeighbor(a: CorpusPhrase, b: CorpusPhrase): boolean {
  if (Math.min(a.count, b.count) / Math.max(a.count, b.count) < 0.8) return false;
  const x = Array.from(a.phrase);
  const y = Array.from(b.phrase);
  const overlap = Math.min(x.length, y.length) - 1;
  if (overlap < 2) return false;
  const tailHead = (p: string[], q: string[]) => p.slice(-overlap).join('') === q.slice(0, overlap).join('');
  return tailHead(x, y) || tailHead(y, x);
}

/**
 * 双方都常提到的词（离线共同记忆用）：2~4 字片段在 TA 和「你」的发言里各出现 ≥ minEach 次，
 * 按「较少一方的次数」排序；被更长且次数相近的片段包含的短片段会被去掉。
 */
export function extractTopicWords(
  targetTexts: string[],
  selfTexts: string[],
  options: { exclude?: string[]; minEach?: number; max?: number } = {}
): string[] {
  const minEach = options.minEach ?? 3;
  const max = options.max ?? 10;
  const exclude = new Set((options.exclude || []).map((word) => word.toLowerCase()));
  const targetCounts = countGrams(targetTexts);
  const selfCounts = countGrams(selfTexts);
  const candidates: Array<{ gram: string; score: number }> = [];
  for (const [gram, targetCount] of targetCounts) {
    const selfCount = selfCounts.get(gram) || 0;
    if (targetCount < minEach || selfCount < minEach) continue;
    if (!/^[一-龥]+$/.test(gram) || laughKey(gram) || !isUsefulGram(gram)) continue;
    if (/[了的吗呢吧啊着过嘛呀]$/.test(gram) || exclude.has(gram)) continue;
    // 以人称代词开头或结尾的多半是句子碎片（「我刚」「给你」），不是话题
    if (/^[我你他她它咱]|[我你他她它]$/.test(gram)) continue;
    candidates.push({ gram, score: Math.min(targetCount, selfCount) });
  }
  candidates.sort((a, b) => b.score - a.score || Array.from(b.gram).length - Array.from(a.gram).length);

  const kept: Array<{ gram: string; score: number }> = [];
  for (const candidate of candidates) {
    const overlapping = kept.some(
      (item) =>
        (item.gram.includes(candidate.gram) || candidate.gram.includes(item.gram)) &&
        Math.min(item.score, candidate.score) / Math.max(item.score, candidate.score) >= 0.6
    );
    if (overlapping) continue;
    kept.push(candidate);
    if (kept.length >= max) break;
  }
  return kept.map((item) => item.gram);
}
