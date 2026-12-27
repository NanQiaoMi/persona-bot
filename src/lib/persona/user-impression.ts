import type { UserImpression } from '@/lib/persona/spec';

const MAX_HABITS = 6;

function cleanText(val: unknown, minLen: number, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.replace(/[\r\n]+/g, ' ').trim();
  if (trimmed.length < minLen) return undefined;
  return trimmed.slice(0, maxLen);
}

/**
 * 安全合并「TA 眼中的你」（按角色完全隔离，去重、上限 6 条观察习惯）
 */
export function mergeUserImpression(
  current: UserImpression | undefined,
  patch: Partial<UserImpression> | undefined,
  nowIso: string = new Date().toISOString()
): { updated: boolean; impression: UserImpression } {
  const base: UserImpression = {
    nickname: current?.nickname,
    summary: current?.summary,
    observedHabits: Array.isArray(current?.observedHabits) ? [...current.observedHabits] : [],
    recentVibe: current?.recentVibe,
    updatedAt: current?.updatedAt,
  };

  if (!patch || typeof patch !== 'object') {
    return { updated: false, impression: base };
  }

  let updated = false;

  const nextNick = cleanText(patch.nickname, 1, 12);
  if (nextNick && nextNick !== base.nickname) {
    base.nickname = nextNick;
    updated = true;
  }

  const nextSummary = cleanText(patch.summary, 6, 100);
  if (nextSummary && nextSummary !== base.summary) {
    base.summary = nextSummary;
    updated = true;
  }

  const nextVibe = cleanText(patch.recentVibe, 4, 60);
  if (nextVibe && nextVibe !== base.recentVibe) {
    base.recentVibe = nextVibe;
    updated = true;
  }

  if (Array.isArray(patch.observedHabits)) {
    for (const raw of patch.observedHabits) {
      const h = cleanText(raw, 4, 60);
      if (!h) continue;
      const norm = h.replace(/[\s，。,.！!？?]/g, '').toLowerCase();
      const dup = base.observedHabits.some(
        (ex) => ex.replace(/[\s，。,.！!？?]/g, '').toLowerCase() === norm
      );
      if (!dup) {
        base.observedHabits.push(h);
        updated = true;
      }
    }
    if (base.observedHabits.length > MAX_HABITS) {
      base.observedHabits = base.observedHabits.slice(-MAX_HABITS);
    }
  }

  if (updated) {
    base.updatedAt = nowIso;
  }

  return { updated, impression: base };
}

const ASK_NAME =
  /^(?:那|你|以后|下次|就|还是|也|都|可以|直接|请|平时|要不|对了|嗯|好|朋友们?|大家|他们|家里人?|同学们?|同事们?)*(?:叫|喊)我[「“"'『]?([^「」『』“”"']{1,10})[」”"'』]?$/;
/** 「叫我起床」「叫我去开会」说的是让人做事，不是称呼 */
const NOT_NAME =
  /^(?:去.*|过[去来]|起[床来]|干(?:活|嘛|啥)|做(?:饭|事|作业|.{3,})|帮.+|回(?:家|去|来|你|话|复|.*电话)|吃(?:饭|药|.饭|.{3,})|别.*|一[声下].*|写(?:作业|代码|报告|东西|稿子?)|开(?:会|门|车|始|机|灯|.{3,})|加(?:班|油|.{3,})|出(?:去|来|门|差)|给.+|把.+|看(?:看|.{2,})|交(?:.{2,})|滚|等.+|早点.*|先.+|来.{2,}|什么.*|怎么.*|啥.*)$|[吗呢?？]$/;

/** 你亲口说的称呼（「叫我小橘就好」）；「别叫我宝宝」这样的不算。说了几次取最后一次 */
export function extractNickname(messages: Array<{ role: string; content: string }>): string | undefined {
  let nickname: string | undefined;
  for (const m of messages) {
    if (m.role !== 'user' || typeof m.content !== 'string') continue;
    for (const clause of m.content.split(/[\s，,。.！!；;~～、]+/)) {
      const quoted = clause.match(/^[^别不]*(?:叫|喊)我[「“"'『]([^「」『』“”"']{1,10})[」”"'』]/)?.[1];
      const name = quoted ?? clause.match(ASK_NAME)?.[1].replace(/(?:就好|就行|就可以|好了|吧|呀|啦|哦|啊|嘛)+$/, '').trim();
      if (name && (quoted || !NOT_NAME.test(name))) nickname = name;
    }
  }
  return nickname;
}

export function buildUserImpressionDirective(impression?: UserImpression): string {
  if (!impression) return '';
  const hasContent =
    Boolean(impression.nickname) ||
    Boolean(impression.summary) ||
    Boolean(impression.recentVibe) ||
    (Array.isArray(impression.observedHabits) && impression.observedHabits.length > 0);
  if (!hasContent) return '';

  const lines = ['## TA 眼中的你（只属于你的主观印象，自然记在心里）'];
  if (impression.nickname) {
    lines.push(`- 习惯称呼：顺口时会叫对方「${impression.nickname}」`);
  }
  if (impression.summary) {
    lines.push(`- 总体印象：${impression.summary}`);
  }
  if (impression.observedHabits?.length > 0) {
    lines.push(`- 注意到的习惯/软肋：${impression.observedHabits.join('；')}`);
  }
  if (impression.recentVibe) {
    lines.push(`- 最近相处感受：${impression.recentVibe}`);
  }
  lines.push('- 请把这些印象自然融进你的关心、吐槽或偏爱里，切忌生硬背诵。');
  return lines.join('\n');
}
