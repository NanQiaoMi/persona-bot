import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/llm/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/llm/client')>();
  return {
    ...actual,
    resolveLlmConfig: (...args: Parameters<typeof actual.resolveLlmConfig>) => ({
      ...actual.resolveLlmConfig(...args),
      canCall: false,
    }),
  };
});

import { POST as parseRoute } from '@/app/api/persona/parse/route';
import type { ParticipantSummary } from '@/lib/parsers';
import { distillPersona } from '@/lib/persona/distiller';
import {
  LOW_SAMPLE_THRESHOLD,
  analyzeImportParticipants,
  extractDistillDonePreview,
  getFormatLabel,
  parseSseEvents,
  pickDefaultParticipants,
  resolveSelfAfterTargetChange,
} from '@/lib/persona/import-wizard';
import type { PersonaRecord } from '@/lib/storage/types';

function makeParticipant(name: string, textCount: number, count = textCount): ParticipantSummary {
  return {
    name,
    count,
    textCount,
    firstAt: '2024-03-01T10:00:00.000Z',
    lastAt: '2024-03-05T10:00:00.000Z',
    samples: [`${name} 的消息`],
  };
}

describe('import-wizard 纯函数逻辑', () => {
  it('pickDefaultParticipants 默认选发言最多者为 TA、次多者为我', () => {
    expect(pickDefaultParticipants([])).toEqual({ targetName: '', selfName: '' });
    expect(pickDefaultParticipants([makeParticipant('阿紫', 80)])).toEqual({
      targetName: '阿紫',
      selfName: '',
    });
    expect(
      pickDefaultParticipants([
        makeParticipant('阿紫', 120),
        makeParticipant('小明', 90),
        makeParticipant('路人', 10),
      ])
    ).toEqual({ targetName: '阿紫', selfName: '小明' });
  });

  it('resolveSelfAfterTargetChange 在 TA 撞上我时自动换另一位', () => {
    const participants = [
      makeParticipant('阿紫', 120),
      makeParticipant('小明', 90),
      makeParticipant('路人', 10),
    ];
    expect(resolveSelfAfterTargetChange(participants, '小明', '小明')).toBe('阿紫');
    expect(resolveSelfAfterTargetChange(participants, '阿紫', '小明')).toBe('小明');
    expect(resolveSelfAfterTargetChange([makeParticipant('阿紫', 10)], '阿紫', '阿紫')).toBe('');
  });

  it('analyzeImportParticipants 正确判定群聊与样本偏少', () => {
    const two = [makeParticipant('阿紫', LOW_SAMPLE_THRESHOLD), makeParticipant('小明', 60)];
    expect(analyzeImportParticipants(two, '阿紫')).toEqual({
      isGroupChat: false,
      targetTextCount: LOW_SAMPLE_THRESHOLD,
      isLowSample: false,
    });

    const groupLow = [
      makeParticipant('阿紫', LOW_SAMPLE_THRESHOLD - 1),
      makeParticipant('小明', 40),
      makeParticipant('路人', 5),
    ];
    expect(analyzeImportParticipants(groupLow, '阿紫')).toEqual({
      isGroupChat: true,
      targetTextCount: LOW_SAMPLE_THRESHOLD - 1,
      isLowSample: true,
    });
  });

  it('extractDistillDonePreview 提取口头禅、3 条共同记忆与 2 组真实对话', () => {
    const persona = {
      name: '阿紫',
      memoriesMd: [
        '# 共同记忆 — 阿紫',
        '- **2024-03-01**：一起去看展',
        '- 2024-03-02：深夜聊热搜',
        '- 2024-03-03：约定去海边',
        '- 2024-03-04：第四条不应出现',
      ].join('\n'),
      spec: {
        fingerprint: { catchphrases: ['芜湖', '笑死'] },
        mind: {
          fewShotExamples: [
            { scene: 'casual', user: '早', assistant: '早呀 [BURST] 醒这么早' },
            { scene: 'comfort', user: '好累', assistant: '摸摸头，先歇会儿' },
            { scene: 'tease', user: '笨蛋', assistant: '你才笨蛋' },
          ],
        },
      },
    } as unknown as PersonaRecord;

    const preview = extractDistillDonePreview({
      persona,
      chatStats: { topCatchphrases: ['笑死', '绝了'] },
    });
    expect(preview.catchphrases).toEqual(['笑死', '绝了', '芜湖']);
    expect(preview.memories).toEqual([
      '2024-03-01：一起去看展',
      '2024-03-02：深夜聊热搜',
      '2024-03-03：约定去海边',
    ]);
    expect(preview.fewShots).toHaveLength(2);
    expect(preview.fewShots[0].user).toBe('早');
  });

  it('parseSseEvents 解析跨 chunk 事件并忽略心跳注释', () => {
    const chunk1 = ': ping\n\nevent: stage\ndata: {"id":"parse"}\n\nevent: warn';
    const r1 = parseSseEvents(chunk1);
    expect(r1.events).toEqual([{ event: 'stage', data: '{"id":"parse"}' }]);
    expect(r1.rest).toBe('event: warn');

    const chunk2 = `${r1.rest}ing\ndata: {"message":"离线"}\n\n`;
    const r2 = parseSseEvents(chunk2);
    expect(r2.events).toEqual([{ event: 'warning', data: '{"message":"离线"}' }]);
    expect(r2.rest).toBe('');
  });

  it('getFormatLabel 返回可读中文名', () => {
    expect(getFormatLabel('wechat-block')).toContain('微信');
    expect(getFormatLabel('unknown')).toBe('未识别格式');
  });
});

describe('parse API forceFormat 与蒸馏 dateRange', () => {
  it('POST /api/persona/parse 支持手动指定 forceFormat', async () => {
    const looseText = '阿紫: 今天去看展吗\n小明: 好呀几点去\n阿紫: 下午三点见';
    const res = await parseRoute(
      new Request('http://localhost/api/persona/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: looseText, forceFormat: 'loose-colon' }),
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; format: string; totalCount: number };
    expect(body.success).toBe(true);
    expect(body.format).toBe('loose-colon');
    expect(body.totalCount).toBe(3);
  });

  it('distillPersona 按 dateRange 过滤消息，无时间戳时保留消息并发警告', async () => {
    const datedChat = [
      '2024-03-01 10:00:00 阿紫: 三月初第一句',
      '2024-03-01 10:01:00 小明: 收到',
      '2024-03-10 10:00:00 阿紫: 三月中旬第一句',
      '2024-03-10 10:01:00 小明: 收到啦',
      '2024-03-10 10:02:00 阿紫: 三月中旬第二句',
      '2024-03-10 10:03:00 阿紫: 三月中旬第三句',
    ].join('\n');

    const filtered = await distillPersona({
      name: '日期过滤测试',
      targetSpeaker: '阿紫',
      selfName: '小明',
      chatLogText: datedChat,
      dateRange: { start: '2024-03-05', end: '2024-03-15' },
      ensureUniqueSlug: true,
    });
    expect(filtered.chatStats?.totalCount).toBe(4);
    expect(filtered.chatStats?.targetCount).toBe(3);

    const undatedChat = '阿紫: 没时间的消息一\n小明: 回复一\n阿紫: 没时间的消息二\n阿紫: 没时间的消息三';
    const undated = await distillPersona({
      name: '无时间测试',
      targetSpeaker: '阿紫',
      selfName: '小明',
      chatLogText: undatedChat,
      dateRange: { start: '2024-03-05' },
      ensureUniqueSlug: true,
    });
    expect(undated.warnings.some((w) => w.includes('没有时间戳'))).toBe(true);
    expect(undated.chatStats?.totalCount).toBe(4);
  });
});
