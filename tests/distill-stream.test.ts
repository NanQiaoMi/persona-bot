import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DistillOptions, DistillResult } from '@/lib/persona/distiller';
import { parseSseEvents } from '@/lib/persona/import-wizard';
import type { PersonaRecord } from '@/lib/storage/types';

const mockState = vi.hoisted(() => ({
  handler: null as
    | null
    | ((input: unknown, options: DistillOptions) => Promise<DistillResult>),
  lastSignal: undefined as AbortSignal | undefined,
}));

vi.mock('@/lib/persona/distiller', () => ({
  distillPersona: vi.fn(async (input: unknown, options: DistillOptions = {}) => {
    mockState.lastSignal = options.signal;
    if (mockState.handler) return mockState.handler(input, options);
    throw new Error('handler not configured');
  }),
}));

function makeFakePersona(name = '阿紫'): PersonaRecord {
  const now = '2026-12-07T00:00:00.000Z';
  return {
    slug: 'azi',
    name,
    version: 'v2.0',
    isPreset: false,
    defaultMode: 'authentic',
    intimacy: 65,
    profile: {
      mbti: 'ENFP',
      attachment: '鲜活真实型',
      personalityTags: ['有主见', '嘴硬心软'],
      avatarEmoji: '✨',
      accentColor: '#10B981',
      bio: '测试角色',
    },
    personaMd: '# 阿紫',
    memoriesMd: '# 共同记忆\n- 2024-03-01 一起去看展',
    aiProfileMd: '画像',
    emotionState: {
      primary: '开心',
      pleasure: 0.3,
      arousal: 0.4,
      dominance: 0.5,
      intensity: 0.5,
      moodLabel: '开心',
      lastUpdated: now,
      decayRate: 0.08,
    },
    corrections: [],
    createdAt: now,
    updatedAt: now,
  };
}

async function readAllSse(response: Response) {
  const text = await response.text();
  return parseSseEvents(text).events.map((evt) => ({
    event: evt.event,
    data: JSON.parse(evt.data) as Record<string, unknown>,
  }));
}

beforeEach(() => {
  mockState.handler = null;
  mockState.lastSignal = undefined;
});

describe('POST /api/persona/distill/stream', () => {
  it('缺少 name 返回 400', async () => {
    const { POST } = await import('@/app/api/persona/distill/stream/route');
    const res = await POST(
      new Request('http://localhost/api/persona/distill/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '   ' }),
      })
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('名称');
  });

  it('按顺序推送 stage、warning 与 done 事件', async () => {
    mockState.handler = async (_input, options) => {
      options.onStage?.({ id: 'parse', label: '读取聊天记录', status: 'running', ms: 0 });
      options.onStage?.({ id: 'parse', label: '读取聊天记录', status: 'done', ms: 12, detail: '共 10 条' });
      options.onStage?.({ id: 'memories', label: '提取共同记忆', status: 'running', ms: 0 });
      options.onWarning?.('有 1/2 段聊天的共同记忆提取失败，已跳过');
      options.onStage?.({ id: 'memories', label: '提取共同记忆', status: 'done', ms: 50 });

      const persona = makeFakePersona();
      return {
        persona,
        isLiveLLM: true,
        chatStats: {
          totalCount: 10,
          targetCount: 6,
          participants: ['阿紫', '小明'],
          topCatchphrases: ['芜湖'],
        },
        stages: { aiProfile: 'a', analysis: 'b', persona: 'c', memories: 'd' },
        stageLog: [
          { id: 'parse', label: '读取聊天记录', status: 'done', ms: 12, detail: '共 10 条' },
          { id: 'memories', label: '提取共同记忆', status: 'done', ms: 50 },
        ],
        warnings: ['有 1/2 段聊天的共同记忆提取失败，已跳过'],
      };
    };

    const { POST } = await import('@/app/api/persona/distill/stream/route');
    const res = await POST(
      new Request('http://localhost/api/persona/distill/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '阿紫', selfName: '小明', chatLogText: 'dummy' }),
      })
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/event-stream');
    const events = await readAllSse(res);
    expect(events.map((e) => e.event)).toEqual(['stage', 'stage', 'stage', 'warning', 'stage', 'done']);
    const done = events[events.length - 1].data;
    expect(done.success).toBe(true);
    expect(done.slug).toBe('azi');
    expect(done.isLiveLLM).toBe(true);
    expect((done.summary as { name: string }).name).toBe('阿紫');
  });

  it('离线兜底时发送 warning + done，不发 error', async () => {
    mockState.handler = async (_input, options) => {
      options.onWarning?.('未配置模型网关或密钥，已改用离线规则蒸馏');
      options.onStage?.({ id: 'offline', label: '离线生成人设（未连接模型）', status: 'done', ms: 8 });
      return {
        persona: makeFakePersona(),
        isLiveLLM: false,
        stages: { aiProfile: 'a', analysis: 'b', persona: 'c', memories: 'd' },
        stageLog: [{ id: 'offline', label: '离线生成人设（未连接模型）', status: 'done', ms: 8 }],
        warnings: ['未配置模型网关或密钥，已改用离线规则蒸馏'],
      };
    };

    const { POST } = await import('@/app/api/persona/distill/stream/route');
    const res = await POST(
      new Request('http://localhost/api/persona/distill/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '阿紫' }),
      })
    );
    const events = await readAllSse(res);
    expect(events.some((e) => e.event === 'error')).toBe(false);
    expect(events.map((e) => e.event)).toEqual(['warning', 'stage', 'done']);
  });

  it('请求中止时把 signal 传给 distillPersona，干净结束且不发 error', async () => {
    const controller = new AbortController();
    mockState.handler = async (_input, options) => {
      options.onStage?.({ id: 'parse', label: '读取聊天记录', status: 'running', ms: 0 });
      controller.abort();
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (options.signal?.aborted) {
        const err = new Error('蒸馏已取消');
        err.name = 'AbortError';
        throw err;
      }
      throw new Error('should have aborted');
    };

    const { POST } = await import('@/app/api/persona/distill/stream/route');
    const res = await POST(
      new Request('http://localhost/api/persona/distill/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ name: '阿紫' }),
      })
    );
    const events = await readAllSse(res);
    expect(mockState.lastSignal?.aborted).toBe(true);
    expect(events.some((e) => e.event === 'error')).toBe(false);
    expect(events.some((e) => e.event === 'done')).toBe(false);
  });

  it('非中止异常时发出 error 事件', async () => {
    mockState.handler = async () => {
      throw new Error('存储写入失败');
    };

    const { POST } = await import('@/app/api/persona/distill/stream/route');
    const res = await POST(
      new Request('http://localhost/api/persona/distill/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '阿紫' }),
      })
    );
    const events = await readAllSse(res);
    expect(events).toEqual([{ event: 'error', data: { message: '存储写入失败' } }]);
  });
});
