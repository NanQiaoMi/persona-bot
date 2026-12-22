import { describe, expect, it } from 'vitest';
import {
  parseStructuredModelOutput,
  splitIntoNaturalMessages,
  splitLiveBursts,
  synthesizePersonaAwareFallback,
} from '@/lib/grok/stream-orchestrator';
import { extractCatchphrases } from '@/lib/persona/corpus/catchphrase';
import { scoreFidelityAgainstReference } from '@/lib/persona/eval/distill-fidelity';
import { buildFingerprintFromLines } from '@/lib/persona/fingerprint';
import { buildOfflineReplyInOwnVoice } from '@/lib/persona/offline-reply';
import { BUILTIN_PRESETS } from '@/lib/persona/presets';
import { blendStyle } from '@/lib/persona/style-blend';
import { PromptAssembler } from '@/lib/prompt-assembler';
import type { PersonaRecord } from '@/lib/storage/types';

const chattyLines = ['笨蛋，早点睡', '芜湖，下班了', '冲鸭', '我在地铁上', '笨蛋，记得带伞'];
const reservedLines = [
  '先别急着改，等他们书面确认了再动，不然又要返工。',
  '看完了，数据口径和前面对不上，你先核一下那张表。',
  '那今天就早点收工，剩下的明天再说，不差这一晚上。',
];

function persona(lines: string[], perTurn: number, catchphrases: string[], source: 'chatlog' | 'persona-md' = 'chatlog') {
  const base = BUILTIN_PRESETS.find((item) => !item.isMaster && item.spec?.mind)!;
  return {
    ...base,
    slug: 'someone',
    emotionState: { ...base.emotionState, sulking: undefined },
    spec: {
      ...base.spec!,
      fingerprint: { ...buildFingerprintFromLines(lines, source), avgBubblesPerTurn: perTurn, catchphrases },
      mind: {
        ...base.spec!.mind!,
        fewShotExamples: [
          { scene: 'daily', user: '周末有什么安排', assistant: '周末想去爬山 [BURST] 你来不来', source: 'chatlog' },
          { scene: 'daily', user: '今天上班好累啊', assistant: '模型编的示例', source: 'llm' },
        ],
      },
    },
  } as PersonaRecord;
}
const chatty = persona(chattyLines, 2, ['笨蛋', '芜湖', '冲鸭']);
const reserved = persona(reservedLines, 1.2, ['那张表']);

describe('连发条数按本人习惯', () => {
  it('一次只发一条的人，提示词里不再出现「分 2~3 条」', () => {
    const prompt = new PromptAssembler().assembleFromRecord(reserved, {
      blendedStyle: blendStyle(reserved.spec!.fingerprint, ['在干嘛'], 'authentic'),
    });
    expect(prompt).toContain('TA 习惯一次只发 1 条');
    expect(prompt).not.toContain('分 2~3 条');
    expect(prompt).not.toContain('插入 1~2 次');
  });

  it('没有连发统计的角色（内置角色、旧角色）沿用原来的规则', () => {
    const { avgBubblesPerTurn: _omit, ...fp } = chatty.spec!.fingerprint!;
    void _omit;
    const style = blendStyle(fp, ['在干嘛'], 'authentic');
    expect(style.burstRule).toBeUndefined();
    expect(new PromptAssembler().assembleFromRecord(chatty, { blendedStyle: style })).toContain('分 2~3 条');
  });
});

it('习惯连发的人，气泡里的换行拆成下一条；不连发的人保持原样', () => {
  const style = (who: PersonaRecord) => blendStyle(who.spec!.fingerprint, [], 'authentic');
  expect(style(chatty).splitLines).toBe(true);
  expect(style(reserved).splitLines).toBe(false);
  expect(splitIntoNaturalMessages(['到家啦\n先歇会儿'], 4, { splitLines: true })).toEqual(['到家啦', '先歇会儿']);
  expect(splitIntoNaturalMessages(['到家啦\n先歇会儿'])).toEqual(['到家啦\n先歇会儿']);
});

it('控制标签多了空格或用全角冒号，也照常生效，不露给用户', () => {
  const raw = '早点睡\n[ FOLLOWUP: 12 | 记得定闹钟 ]\n[ STICKER ：晚安 ]';
  const parsed = parseStructuredModelOutput(raw, '');
  expect(parsed.bursts).toEqual(['早点睡']);
  expect(parsed.followup).toEqual({ delaySec: 12, content: '记得定闹钟' });
  expect(parsed.mediaCards).toEqual([{ type: 'sticker', caption: '晚安' }]);
  expect(splitLiveBursts(raw)).toEqual(['早点睡']);
});

describe('口头禅不收切碎的半句话', () => {
  it('去掉总是接着同一个字的片段，保留真正的口头禅', () => {
    const things = ['预算', '排期', '成本', '人手'];
    const target = Array.from({ length: 40 }, (_, i) => [
      `钱是多一点，不过你得想清楚通勤和${things[i % 4]}能不能接受`,
      `${['笑死', '笑死，真的假的', '你笑死我了', '这也太好笑了笑死'][i % 4]}`,
    ]).flat();
    const phrases = extractCatchphrases(target, []).map((item) => item.phrase);
    expect(phrases).toContain('笑死');
    for (const fragment of ['你得想清', '想清楚通', '楚通勤和', '能不能接']) {
      expect(phrases).not.toContain(fragment);
    }
  });
});

describe('离线兜底用本人的口吻', () => {
  const ask = (who: PersonaRecord, text: string, isEmotional = false) =>
    buildOfflineReplyInOwnVoice(who, text, { isEmotional, historyCount: 1 });

  it('相似的话直接用本人真实说过的回复，模型编的示例不拿来充数', () => {
    expect(ask(chatty, '周末有什么安排呀')).toEqual(['周末想去爬山', '你来不来']);
    expect(ask(chatty, '今天上班好累啊', true)!.join()).not.toContain('模型编的示例');
  });

  it('长短、条数、句号跟着本人走；「那张表」这种不会被当成开场白', () => {
    const texts = ['在干嘛', '刚到家', '外面下雨了', '明天开会', '好困', '到了吗'];
    const short = texts.map((text) => ask(chatty, text)!);
    expect(short.every((lines) => lines.length === 2 && lines.every((line) => line.length <= 10))).toBe(true);
    const withOpening = short.filter((lines) => /^(?:笨蛋|芜湖)，/.test(lines[0])).length;
    expect(withOpening).toBeGreaterThan(0);
    expect(withOpening).toBeLessThan(short.length);
    for (const text of texts) {
      const lines = ask(reserved, text)!;
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/。$/);
      expect(lines[0]).not.toContain('那张表');
    }
  });

  it('不是从聊天记录来的角色，以及挑衅试探，都沿用原来的处理', () => {
    expect(ask(persona(chattyLines, 2, [], 'persona-md'), '在干嘛')).toBeNull();
    const raw = synthesizePersonaAwareFallback(chatty, '你是AI吧', 'authentic', null, false, false, 1);
    expect(parseStructuredModelOutput(raw, '').bursts.join()).toContain('试探');
  });
});

it('口头禅比本人多得多算硬塞，要扣分', () => {
  const score = (generated: string) =>
    scoreFidelityAgainstReference(
      Array.from({ length: 4 }, (_, i) => ({ generated: [generated], reference: [i === 0 ? '笨蛋' : '好的呀'] })),
      { catchphrases: ['笨蛋'] }
    ).subscores.catchphrase;
  expect(score('笨蛋，早点睡')).toBe(50);
});
