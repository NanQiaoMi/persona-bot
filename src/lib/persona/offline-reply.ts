import { lexicalOverlapScore } from '@/lib/persona/few-shot';
import type { PersonaRecord } from '@/lib/storage/types';

/**
 * 没连上模型时，从聊天记录蒸馏的角色怎么接话：
 * 先找本人在相似场合真实说过的回复；找不到再用中性短句，长短、句号、条数和开头的口头禅都按本人习惯。
 * 只复用真实内容，不替 TA 编造事情。
 */

/** 对方这句话与真实对话里的上句至少要这么像，才直接用那句真实回复 */
const MIN_OVERLAP = 0.6;
const SHORT_TALKER_LEN = 14;

const NEUTRAL = {
  short: ['我在呢', '刚看到', '你接着说', '我听着呢'],
  long: [
    '刚看到你发的，手头的事忙得差不多了，你接着说吧',
    '我在听，你慢慢说，不用着急',
    '嗯，知道了，后面有什么情况再跟我说一声',
  ],
};
const COMFORT = {
  short: ['先歇会儿', '别硬撑', '我听着呢'],
  long: [
    '听着就够累的，今天先别硬撑了，剩下的明天再说',
    '先缓一缓，想说的时候再说，我听着呢',
  ],
};

/** 本人真的拿来开头的口头禅，如「笨蛋，早点睡」里的「笨蛋」 */
function openingPhrases(persona: PersonaRecord): string[] {
  const fingerprint = persona.spec?.fingerprint;
  const lines = [
    ...(fingerprint?.sampleQuotes || []),
    ...(fingerprint?.catchphrases || []),
    ...realExamples(persona).flatMap((example) => example.assistant.split('[BURST]')),
  ].map((line) => line.trim());
  return (fingerprint?.catchphrases || []).filter(
    (phrase) =>
      Array.from(phrase).length <= 4 &&
      lines.some((line) => line.startsWith(phrase) && /^[，,！!～~]/.test(line.slice(phrase.length)))
  );
}

function realExamples(persona: PersonaRecord) {
  return (persona.spec?.mind?.fewShotExamples || []).filter((example) => example.source === 'chatlog');
}

/** 不是从聊天记录蒸馏的角色返回 null，沿用原来的模板 */
export function buildOfflineReplyInOwnVoice(
  persona: PersonaRecord,
  userMessage: string,
  options: { isEmotional: boolean; historyCount: number }
): string[] | null {
  const fingerprint = persona.spec?.fingerprint;
  if (fingerprint?.source !== 'chatlog' || fingerprint.sampleCount < 3) return null;

  const [best] = realExamples(persona)
    .map((example) => ({ example, score: lexicalOverlapScore(userMessage, example.user) }))
    .sort((a, b) => b.score - a.score);
  if (best && best.score >= MIN_OVERLAP) {
    return best.example.assistant.split('[BURST]').map((line) => line.trim()).filter(Boolean);
  }

  const pool = (options.isEmotional ? COMFORT : NEUTRAL)[
    fingerprint.avgBubbleLen < SHORT_TALKER_LEN ? 'short' : 'long'
  ];
  // 同一句话重复问时结果稳定，不同的话则错开
  const seed = Array.from(userMessage).reduce((sum, char) => sum + char.codePointAt(0)!, options.historyCount);
  const count = Math.min(pool.length, (fingerprint.avgBubblesPerTurn ?? 1) >= 1.6 ? 2 : 1);
  const lines = Array.from({ length: count }, (_, index) => pool[(seed + index) % pool.length]);

  const openings = openingPhrases(persona);
  // 三次里大约两次带口头禅，每句都带就成了硬塞
  if (openings.length > 0 && seed % 3 !== 0) lines[0] = `${openings[seed % openings.length]}，${lines[0]}`;
  return fingerprint.trailingPeriodRate >= 0.4 ? lines.map((line) => `${line}。`) : lines;
}
