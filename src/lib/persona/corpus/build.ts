import type { ParseChatLogResult, ParsedChatMessage, ParticipantSummary } from '@/lib/parsers';
import { extractCatchphrases } from './catchphrase';
import { buildPairs } from './pairs';
import { evenlySample } from './sample';
import type { CorpusLine, PersonaCorpus } from './types';
import { CORPUS_TARGET_LINES_CAP } from './types';

/**
 * 把解析好的聊天记录压成语料包（纯规则，不调模型）。
 */

export interface BuildCorpusOptions {
  /** TA 的昵称（用户在向导里点选，或手填） */
  targetName: string;
  /** 「我」是谁；不填时：单聊自动取另一方，群聊为 null（除 TA 外所有人都算对话方） */
  selfName?: string | null;
  filenames?: string[];
  importedAt?: string;
}

export interface BuildCorpusResult {
  corpus: PersonaCorpus;
  /** 记录里实际匹配到的 TA 昵称；没找到时为 null */
  resolvedTarget: string | null;
  resolvedSelf: string | null;
  warnings: string[];
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '');
}

/** 精确 → 忽略大小写空格 → 互相包含（至少 2 个字），依次放宽 */
export function resolveParticipant(participants: ParticipantSummary[], wanted: string): string | null {
  const target = wanted?.trim();
  if (!target) return null;
  const exact = participants.find((participant) => participant.name === target);
  if (exact) return exact.name;
  const norm = normalizeName(target);
  const loose = participants.find((participant) => normalizeName(participant.name) === norm);
  if (loose) return loose.name;
  if (Array.from(norm).length >= 2) {
    const partial = participants.find((participant) => {
      const candidate = normalizeName(participant.name);
      return candidate.includes(norm) || (Array.from(candidate).length >= 2 && norm.includes(candidate));
    });
    if (partial) return partial.name;
  }
  return null;
}

const NOT_A_NICKNAME = new Set<string>([
  '哈哈', '哈哈哈', '嗯', '嗯嗯', '啊', '哦', '噢', '好', '好的', '好吧', '好呀', '好啊', '行', '行吧', '对', '对啊',
  '是', '是啊', '不是', '没有', '没事', '可以', '算了', '真的', '我', '你', '他', '她', '它', '我们', '你们', '那',
  '这', '然后', '所以', '但是', '不过', '其实', '还有', '而且', '就是', '什么', '怎么', '为什么', '哪里', '谁',
  '吗', '呢', '吧', '啦', '嘛', '呀', '哎', '唉', '诶', '欸', '嘿', '喂', 'emm', 'ok', 'okk', '笑死', '救命',
  '天哪', '天呐', '我靠', '卧槽', '完了', '不行', '等等', '稍等', '晚安', '早安', '早', '晚', '今天', '明天',
  '昨天', '现在', '刚才', '刚刚', '马上', '收到', '知道了', '谢谢', '辛苦了', '拜拜', '再见', '在吗', '人呢',
  '服了', '无语', '离谱', '绝了', '牛', '厉害', '可爱', '图片', '表情', '芜湖', '好家伙', '冲鸭', '哇', '哇塞',
  '天啊', '我去', '啧', '害', '嗐', '哎呀', '哎哟', '哦豁', '好耶', '耶', '妈呀', '我的天',
]);

const SECOND_PERSON = /[你妳您]/;
/** 称呼至少要有这么大比例出现在「对你说话」的句子里，用来排除「芜湖，下班了」这类感叹词 */
const MIN_ADDRESS_RATIO = 0.2;

/** 从 TA 的话里找 TA 对你的称呼：句首「宝，……」或句尾「……呢宝」这类位置上的高频短词 */
export function extractNicknamesForSelf(targetTexts: string[], selfName: string | null): string[] {
  const counts = new Map<string, number>();
  const addressed = new Map<string, number>();
  const bump = (word: string, rest: string) => {
    const w = word.trim();
    if (!w || NOT_A_NICKNAME.has(w.toLowerCase())) return;
    counts.set(w, (counts.get(w) || 0) + 1);
    if (SECOND_PERSON.test(rest)) addressed.set(w, (addressed.get(w) || 0) + 1);
  };
  const lead = /^([一-龥A-Za-z]{1,4})[，,～~！!\s]/u;
  const tail = /[，,\s]([一-龥A-Za-z]{1,4})[～~！!？?。…]*$/u;
  for (const text of targetTexts) {
    const line = text.trim();
    if (!line || Array.from(line).length > 60) continue;
    const head = line.match(lead);
    if (head) bump(head[1], line.slice(head[0].length));
    const end = line.match(tail);
    if (end) bump(end[1], line.slice(0, end.index));
  }
  // 句首句尾候选：必须有一定比例是在对你说话
  for (const [word, count] of counts) {
    if ((addressed.get(word) || 0) / count < MIN_ADDRESS_RATIO) counts.delete(word);
  }

  // 你的昵称（或它的后两个字，如「王小明」→「小明」）在 TA 的话里出现，也算称呼
  if (selfName) {
    const candidates = new Set<string>([selfName]);
    const chars = Array.from(selfName);
    if (chars.length >= 3) candidates.add(chars.slice(-2).join(''));
    for (const candidate of candidates) {
      if (Array.from(candidate).length < 2) continue;
      const hits = targetTexts.filter((text) => text.includes(candidate)).length;
      if (hits > 0) counts.set(candidate, Math.max(counts.get(candidate) || 0, hits));
    }
  }

  const minHits = Math.max(3, Math.ceil(targetTexts.length * 0.002));
  return Array.from(counts.entries())
    .filter(([, count]) => count >= minHits)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([word]) => word);
}

function isTextMessage(message: ParsedChatMessage): boolean {
  return !message.isSystem && message.type === 'text' && message.content.trim().length > 0;
}

export function buildCorpus(parsed: ParseChatLogResult, options: BuildCorpusOptions): BuildCorpusResult {
  const warnings: string[] = [];
  const messages = parsed.messages.filter((message) => !message.isSystem);
  const resolvedTarget = resolveParticipant(parsed.participants, options.targetName);

  if (!resolvedTarget && parsed.participants.length > 0) {
    const names = parsed.participants.slice(0, 5).map((participant) => participant.name).join('、');
    warnings.push(`聊天记录里没找到「${options.targetName}」的发言，请从识别出的人里选一个：${names}`);
  }

  let resolvedSelf: string | null = null;
  if (options.selfName) {
    resolvedSelf = resolveParticipant(parsed.participants, options.selfName);
    if (!resolvedSelf) warnings.push(`聊天记录里没找到「${options.selfName}」，已把除 TA 以外的人都当作对话方`);
  } else if (resolvedTarget) {
    const others = parsed.participants.filter((participant) => participant.name !== resolvedTarget);
    if (others.length === 1) resolvedSelf = others[0].name;
  }

  const isTarget = (sender: string) => resolvedTarget !== null && sender === resolvedTarget;
  const isUser = (sender: string) =>
    resolvedSelf ? sender === resolvedSelf : resolvedTarget !== null && sender !== resolvedTarget;

  const targetMessages = messages.filter((message) => isTarget(message.sender) && isTextMessage(message));
  const selfMessages = messages.filter((message) => isUser(message.sender) && isTextMessage(message));

  const allTargetLines: CorpusLine[] = targetMessages.map((message) => ({
    t: message.hasTimestamp ? message.timestamp.toISOString() : '',
    text: message.content.trim(),
  }));
  const targetLines = evenlySample(allTargetLines, CORPUS_TARGET_LINES_CAP);

  const activeHours = Array.from({ length: 24 }, () => 0);
  for (const message of targetMessages) {
    if (message.hasTimestamp) activeHours[message.timestamp.getHours()] += 1;
  }

  const pairs = buildPairs(messages, isTarget, isUser);

  // 连发习惯：TA 每次接话平均几条（相邻两条间隔 < 30 分钟、中间没人插话算同一轮）
  let turns = 0;
  let previousSide: 'target' | 'other' | null = null;
  let previous: ParsedChatMessage | null = null;
  for (const message of messages) {
    if (!isTextMessage(message)) continue;
    const side = isTarget(message.sender) ? 'target' : 'other';
    const sameTurn =
      side === 'target' &&
      previousSide === 'target' &&
      previous !== null &&
      (!message.hasTimestamp ||
        !previous.hasTimestamp ||
        message.timestamp.getTime() - previous.timestamp.getTime() < 30 * 60 * 1000);
    if (side === 'target' && !sameTurn) turns += 1;
    previousSide = side;
    previous = message;
  }

  const totalChars = allTargetLines.reduce((sum, line) => sum + Array.from(line.text).length, 0);
  const targetTexts = targetLines.map((line) => line.text);
  const selfTexts = evenlySample(selfMessages, CORPUS_TARGET_LINES_CAP).map((message) => message.content.trim());

  if (resolvedTarget && targetMessages.length < 50) {
    warnings.push(`TA 只有 ${targetMessages.length} 条文字发言，样本偏少，像度会打折`);
  }

  const corpus: PersonaCorpus = {
    version: 1,
    source: {
      format: parsed.format,
      importedAt: options.importedAt || new Date().toISOString(),
      filenames: options.filenames || [],
    },
    targetName: resolvedTarget || options.targetName,
    selfName: resolvedSelf,
    stats: {
      total: messages.length,
      targetText: targetMessages.length,
      selfText: selfMessages.length,
      dateRange: parsed.dateRange,
      activeHours,
      avgLen: allTargetLines.length ? Math.round(totalChars / allTargetLines.length) : 0,
      avgBubblesPerTurn: turns ? Number((targetMessages.length / turns).toFixed(2)) : 0,
    },
    targetLines,
    pairs,
    catchphrases: extractCatchphrases(targetTexts, selfTexts),
    nicknamesForSelf: extractNicknamesForSelf(targetTexts, resolvedSelf),
  };

  return { corpus, resolvedTarget, resolvedSelf, warnings };
}
