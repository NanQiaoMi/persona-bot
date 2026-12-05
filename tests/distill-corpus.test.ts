import { describe, expect, it } from 'vitest';
import { parseChatLog } from '@/lib/parsers';
import {
  buildCorpus,
  buildMemoryChunks,
  CATCHPHRASE_STOPWORDS,
  deleteCorpus,
  extractNicknamesForSelf,
  loadCorpus,
  sampleRepresentativeLines,
  saveCorpus,
  selectFewShotsFromPairs,
  type CorpusLine,
} from '@/lib/persona/corpus';
import { generateSyntheticChat } from './fixtures/synthetic-chat';

const chatText = generateSyntheticChat();
const parsed = parseChatLog(chatText);

describe('语料包：口头禅、称呼、真实对话对', () => {
  const { corpus, resolvedTarget, resolvedSelf } = buildCorpus(parsed, { targetName: '阿紫' });

  it('合成记录约 2000 条，单聊自动认出「我」', () => {
    expect(corpus.stats.total).toBeGreaterThan(1500);
    expect(resolvedTarget).toBe('阿紫');
    expect(resolvedSelf).toBe('小明');
    expect(corpus.stats.avgBubblesPerTurn).toBeGreaterThan(1.3);
    expect(corpus.stats.activeHours.reduce((a, b) => a + b, 0)).toBe(corpus.stats.targetText);
  });

  it('口头禅是 TA 高频且「我」不常说的，不含停用词', () => {
    const phrases = corpus.catchphrases.map((item) => item.phrase);
    expect(phrases).toEqual(expect.arrayContaining(['芜湖', '冲鸭', '好家伙']));
    expect(phrases).not.toContain('收到');
    for (const phrase of phrases) expect(CATCHPHRASE_STOPWORDS.has(phrase)).toBe(false);
    for (const item of corpus.catchphrases) expect(item.count).toBeGreaterThanOrEqual(5);
  });

  it('从句首句尾识别出 TA 对我的称呼', () => {
    expect(corpus.nicknamesForSelf[0]).toBe('笨蛋');
    expect(extractNicknamesForSelf(['哈哈，好的', '嗯，知道了'], null)).toEqual([]);
  });

  it('真实对话对保留连发，few-shot 都是原话并标记 chatlog', () => {
    expect(corpus.pairs.length).toBeGreaterThan(0);
    expect(corpus.pairs.length).toBeLessThanOrEqual(300);
    const shots = selectFewShotsFromPairs(corpus.pairs, 8);
    expect(shots.length).toBeGreaterThan(0);
    expect(shots.length).toBeLessThanOrEqual(8);
    for (const shot of shots) {
      expect(shot.source).toBe('chatlog');
      expect(chatText).toContain(shot.user);
      for (const bubble of shot.assistant.split(' [BURST] ')) expect(chatText).toContain(bubble);
    }
  });

  it('间隔超过 30 分钟的回复不算一对', () => {
    const log = [
      '2024-05-01 10:00 小明: 你今天几点下班',
      '2024-05-01 12:30 阿紫: 刚看到消息，六点左右',
      '2024-05-01 12:35 小明: 那我去接你',
      '2024-05-01 12:36 阿紫: 好呀等你',
      '2024-05-01 12:36 阿紫: 别迟到',
    ].join('\n');
    const small = buildCorpus(parseChatLog(log), { targetName: '阿紫' }).corpus;
    expect(small.pairs).toHaveLength(1);
    expect(small.pairs[0].user).toContain('那我去接你');
    expect(small.pairs[0].reply).toEqual(['好呀等你', '别迟到']);
  });

  it('没找到 TA 时给出可操作的提示', () => {
    const result = buildCorpus(parsed, { targetName: '不存在的人' });
    expect(result.resolvedTarget).toBeNull();
    expect(result.warnings.join('')).toContain('没找到「不存在的人」');
  });
});

describe('代表性采样与记忆分段', () => {
  it('采样覆盖首、中、尾三段时间，且受字数预算约束', () => {
    const lines: CorpusLine[] = Array.from({ length: 900 }, (_, index) => ({
      t: new Date(2024, 0, 1 + Math.floor(index / 10)).toISOString(),
      text: `第${index}条：今天发生了一些事情${index % 7 === 0 ? '，我真的很想跟你说说' : ''}`,
    }));
    const sample = sampleRepresentativeLines(lines, { charBudget: 1500 });
    const indices = sample.map((text) => Number(text.match(/^第(\d+)条/)?.[1]));
    expect(indices.some((i) => i < 300)).toBe(true);
    expect(indices.some((i) => i >= 300 && i < 600)).toBe(true);
    expect(indices.some((i) => i >= 600)).toBe(true);
    expect(sample.join('').length).toBeLessThanOrEqual(1500);
    expect(new Set(sample).size).toBe(sample.length);
  });

  it('记忆分段不超过 12 块，每块不超过 6000 字，带时间和双方发言', () => {
    const chunks = buildMemoryChunks(parsed.messages);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.length).toBeLessThanOrEqual(12);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(6000);
      expect(chunk.text).toMatch(/^\[2024-\d{2}-\d{2} \d{2}:\d{2}\] /);
      expect(chunk.text).toContain('阿紫: ');
      expect(chunk.text).toContain('小明: ');
    }
    const starts = chunks.map((chunk) => chunk.start || '');
    expect([...starts].sort()).toEqual(starts);
  });
});

describe('corpus.json 只存本机', () => {
  it('能写入、读回、删除', async () => {
    const { corpus } = buildCorpus(parsed, { targetName: '阿紫', filenames: ['synthetic.txt'] });
    await saveCorpus('corpus-roundtrip', corpus);
    const loaded = await loadCorpus('corpus-roundtrip');
    expect(loaded?.targetName).toBe('阿紫');
    expect(loaded?.targetLines.length).toBe(corpus.targetLines.length);
    expect(loaded?.source.filenames).toEqual(['synthetic.txt']);
    expect(await deleteCorpus('corpus-roundtrip')).toBe(true);
    expect(await loadCorpus('corpus-roundtrip')).toBeNull();
    expect(await deleteCorpus('corpus-roundtrip')).toBe(false);
  });
});
