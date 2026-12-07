import { describe, expect, it } from 'vitest';
import { parseChatLog } from '@/lib/parsers';
import {
  formatFidelityBaselineMarkdown,
  scoreFidelityAgainstReference,
  splitChatLogForHoldout,
} from '@/lib/persona/eval/distill-fidelity';
import { generateSyntheticChat } from './fixtures/synthetic-chat';

describe('distill-fidelity 纯规则评测', () => {
  it('splitChatLogForHoldout 按时间 90/10 切分且不把考题泄露进训练集', () => {
    const raw = generateSyntheticChat({ days: 20, exchangesPerDay: 8, seed: 7 });
    const parsed = parseChatLog(raw);
    const split = splitChatLogForHoldout(parsed.messages, {
      targetName: '阿紫',
      selfName: '小明',
      holdoutRatio: 0.1,
      maxQuestions: 10,
    });

    expect(split.resolvedTarget).toBe('阿紫');
    expect(split.resolvedSelf).toBe('小明');
    expect(split.trainCount).toBeGreaterThan(split.holdoutCount);
    expect(split.holdoutCount).toBeGreaterThan(0);
    expect(split.questions.length).toBeGreaterThan(0);
    expect(split.questions.length).toBeLessThanOrEqual(10);

    // 验证训练文本中最后一条消息时间严格早于或等于第一条考题时间
    const reParsedTrain = parseChatLog(split.trainText);
    const lastTrainAt = reParsedTrain.messages[reParsedTrain.messages.length - 1]?.timestamp.getTime() ?? 0;
    const firstQuestionAt = split.questions[0]?.t ? new Date(split.questions[0].t).getTime() : 0;
    if (firstQuestionAt > 0) {
      expect(lastTrainAt).toBeLessThanOrEqual(firstQuestionAt);
    }
  });

  it('splitChatLogForHoldout 保留多行消息内容', () => {
    const blockLog = [
      '2024-03-01 10:00:00 小明',
      '早安',
      '2024-03-01 10:01:00 阿紫',
      '早呀',
      '今天记得带伞',
      '2024-03-02 10:00:00 小明',
      '晚饭吃啥',
      '2024-03-02 10:01:00 阿紫',
      '去吃面吧',
    ].join('\n');
    const parsed = parseChatLog(blockLog);
    const split = splitChatLogForHoldout(parsed.messages, {
      targetName: '阿紫',
      selfName: '小明',
      holdoutRatio: 0.25,
    });
    expect(split.trainText).toContain('早呀\n今天记得带伞');
  });

  it('scoreFidelityAgainstReference 对完全一致回复给出高分', () => {
    const report = scoreFidelityAgainstReference(
      [
        { generated: ['芜湖，终于下班了', '笨蛋你吃饭了没'], reference: ['芜湖，终于下班了', '笨蛋你吃饭了没'] },
        { generated: ['好家伙这也太离谱了'], reference: ['好家伙这也太离谱了'] },
      ],
      { catchphrases: ['芜湖', '好家伙'], mode: 'live', sourceLabel: 'synthetic-fixture' }
    );
    expect(report.total).toBe(100);
    expect(report.subscores).toEqual({
      length: 100,
      burst: 100,
      punctuationEmoji: 100,
      catchphrase: 100,
      deAI: 100,
    });
  });

  it('AI 客服腔、OOC 与 Markdown 排版会显著拉低 deAI 和总分', () => {
    const report = scoreFidelityAgainstReference(
      [
        {
          generated: '作为一个人工智能语言模型，希望这能帮到你：\n1. 首先好好休息\n2. 随时告诉我',
          reference: ['笨蛋早点睡', '明天还要开会呢'],
        },
      ],
      { catchphrases: ['笨蛋'], mode: 'live' }
    );
    expect(report.stats.aiClicheHits).toBeGreaterThanOrEqual(3);
    expect(report.stats.oocHits).toBeGreaterThanOrEqual(1);
    expect(report.stats.markdownHits).toBeGreaterThanOrEqual(1);
    expect(report.subscores.deAI).toBeLessThan(30);
    expect(report.total).toBeLessThan(50);
  });

  it('句长和连发习惯差异会拉低 length 和 burst 分数，口头禅缺失拉低 catchphrase', () => {
    const report = scoreFidelityAgainstReference(
      [
        {
          generated: ['这是一句非常长非常长非常长非常长非常长非常长非常长非常长而且完全没有口头禅的单个长回复'],
          reference: ['芜湖', '冲鸭', '走起'],
        },
      ],
      { catchphrases: ['芜湖', '冲鸭'] }
    );
    expect(report.subscores.length).toBeLessThan(40);
    expect(report.subscores.burst).toBeLessThan(50);
    expect(report.subscores.catchphrase).toBe(0);
  });

  it('formatFidelityBaselineMarkdown 只输出分数和聚合统计，不泄露原话', () => {
    const secretLine = '机密原话绝对不能出现在基线文档里';
    const report = scoreFidelityAgainstReference(
      [{ generated: [secretLine], reference: [secretLine] }],
      { sourceLabel: 'synthetic-fixture', mode: 'offline' }
    );
    const md = formatFidelityBaselineMarkdown(report, '2026-12-07');
    expect(md).toContain('2026-12-07 基线');
    expect(md).toContain('综合还原度 (total)');
    expect(md).toContain('句长接近度 (length)');
    expect(md).not.toContain(secretLine);
  });
});
