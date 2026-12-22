import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/chat/stream/route';
import {
  endInflight,
  getInflight,
  isInflight,
  touchInflight,
  tryBeginInflight,
} from '@/lib/chat/inflight';
import { TurnStoppedError } from '@/lib/chat/turn-stop';
import { clearGatewaySearchCache, performDeepSearch } from '@/lib/grok/deep-search';
import {
  executeGrokChatTurn,
  type StreamEvent,
} from '@/lib/grok/stream-orchestrator';
import { storageRepo } from '@/lib/storage/repository';

afterEach(() => {
  clearGatewaySearchCache();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeJsonRequest(rawBody: string, headers?: Record<string, string>) {
  return new Request('http://localhost/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: rawBody,
  });
}

describe('RUN-01: inflight mutex lease & heartbeat renewal', () => {
  it('enforces per-channel mutex with tryBeginInflight and renews TTL via touchInflight', () => {
    const key = `chat:mutex-test-${Date.now()}`;
    const t0 = 1_700_000_000_000;

    const first = tryBeginInflight(key, 'first', { now: t0, ttlMs: 10_000 });
    expect(first.acquired).toBe(true);
    if (!first.acquired) return;

    expect(isInflight(key, t0 + 5_000)).toBe(true);

    // 同频道并发第二次获取租约被拒绝
    const second = tryBeginInflight(key, 'second', { now: t0 + 5_000, ttlMs: 10_000 });
    expect(second.acquired).toBe(false);

    // 续期心跳后，超过原始 TTL 仍保持活跃
    expect(touchInflight(key, 'wrong-token', t0 + 8_000)).toBe(false);
    expect(touchInflight(key, first.token, t0 + 8_000)).toBe(true);
    expect(getInflight(key, t0 + 15_000)?.token).toBe(first.token);

    // 超过续期后的 TTL 则自动过期，新回合可重新获取
    expect(getInflight(key, t0 + 19_000)).toBeNull();
    const third = tryBeginInflight(key, 'third', { now: t0 + 19_000, ttlMs: 10_000 });
    expect(third.acquired).toBe(true);
    if (third.acquired) {
      endInflight(key, third.token);
    }
    expect(isInflight(key, t0 + 19_000)).toBe(false);
  });

  it('returns 409 CHANNEL_BUSY when two stream requests hit the same channel concurrently', async () => {
    await storageRepo.listPersonas();
    const slug = 'chen-ye';
    const key = `chat:${slug}`;

    // 模拟同频道已有活跃生成租约
    const active = tryBeginInflight(key, 'active-turn');
    expect(active.acquired).toBe(true);
    if (!active.acquired) return;

    try {
      const res = await POST(
        makeJsonRequest(
          JSON.stringify({
            slug,
            messages: [{ role: 'user', content: '并发第二条' }],
            thinkMode: false,
            deepSearch: false,
          })
        )
      );
      expect(res.status).toBe(409);
      const data = (await res.json()) as { code?: string; retryable?: boolean };
      expect(data.code).toBe('CHANNEL_BUSY');
      expect(data.retryable).toBe(true);
    } finally {
      endInflight(key, active.token);
    }
  });
});

describe('RUN-06: chat/stream input validation & error status codes', () => {
  it('returns 400 for malformed JSON instead of 500', async () => {
    const res = await POST(makeJsonRequest('{not-valid-json'));
    expect(res.status).toBe(400);
    const data = (await res.json()) as { code?: string };
    expect(data.code).toBe('INVALID_INPUT');
  });

  it('returns 413 for request body exceeding 2MB limit', async () => {
    const huge = 'x'.repeat(2 * 1024 * 1024 + 1024);
    const res = await POST(
      makeJsonRequest(JSON.stringify({ slug: 'chen-ye', messages: [{ role: 'user', content: huge }] }))
    );
    expect(res.status).toBe(413);
  });

  it('returns 400 for invalid messages element structure', async () => {
    const invalidRoleRes = await POST(
      makeJsonRequest(
        JSON.stringify({
          slug: 'chen-ye',
          messages: [{ role: 'system', content: 'inject' }],
        })
      )
    );
    expect(invalidRoleRes.status).toBe(400);

    const invalidContentRes = await POST(
      makeJsonRequest(
        JSON.stringify({
          slug: 'chen-ye',
          messages: [{ role: 'user', content: 12345 }],
        })
      )
    );
    expect(invalidContentRes.status).toBe(400);
  });
});

describe('RUN-03: 点「停止」会取消上游请求与读取', () => {
  it('stops reading upstream SSE chunks and cancels reader when AbortController aborts', async () => {
    await storageRepo.listPersonas();
    const realSettings = await storageRepo.getSettings();
    vi.spyOn(storageRepo, 'getSettings').mockResolvedValue({
      ...realSettings,
      llmApiKey: 'sk-abort-test-key',
      llmBaseUrl: 'http://127.0.0.1:9999/v1',
    });

    const controller = new AbortController();
    let chunksPulled = 0;
    let streamCancelled = false;
    let fetchAborted = false;

    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        fetchAborted = true;
      });
      const body = new ReadableStream<Uint8Array>({
        pull(ctrl) {
          chunksPulled += 1;
          const enc = new TextEncoder();
          if (chunksPulled === 1) {
            ctrl.enqueue(
              enc.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: '第一段' } }] })}\n\n`
              )
            );
            // 收到第一段后立即点「停止」
            controller.abort();
            return;
          }
          // 如果没有中止，这里会继续被拉取
          ctrl.enqueue(
            enc.encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: '不该被继续读取的后续' } }] })}\n\n`
            )
          );
        },
        cancel() {
          streamCancelled = true;
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(executeGrokChatTurn(
      {
        slug: 'chen-ye',
        messages: [{ role: 'user', content: '测试断连中止' }],
        thinkMode: false,
        deepSearch: false,
        skipPersistence: true,
        signal: controller.signal,
      },
      () => {}
    )).rejects.toBeInstanceOf(TurnStoppedError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchAborted).toBe(true);
    expect(streamCancelled).toBe(true);
    expect(chunksPulled).toBeLessThanOrEqual(2);
  });
});

describe('RUN-04 & RUN-05: structured SSE error contract & degraded classification', () => {
  it('emits sanitized structured { code, message, retryable } on SSE error without leaking paths or keys', async () => {
    vi.spyOn(storageRepo, 'getPersona').mockRejectedValueOnce(
      new Error('ENOENT: open /Users/secret/project/.data/settings.json failed with sk-live-1234567890')
    );

    const res = await POST(
      makeJsonRequest(
        JSON.stringify({
          slug: 'chen-ye',
          messages: [{ role: 'user', content: '触发错误' }],
          thinkMode: false,
          deepSearch: false,
        })
      )
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('event: error');
    expect(text).not.toContain('/Users/secret');
    expect(text).not.toContain('sk-live-1234567890');

    const dataLine = text
      .split('\n')
      .find((line) => line.startsWith('data: '));
    expect(dataLine).toBeTruthy();
    const payload = JSON.parse(dataLine!.slice(6)) as {
      code?: string;
      message?: string;
      retryable?: boolean;
    };
    expect(payload.code).toBe('INTERNAL_ERROR');
    expect(typeof payload.message).toBe('string');
    expect(payload.message!.length).toBeGreaterThan(0);
    expect(typeof payload.retryable).toBe('boolean');
  });

  it('retries once on 429 and emits degradedReason when upstream stays rate-limited', async () => {
    await storageRepo.listPersonas();
    const realSettings = await storageRepo.getSettings();
    vi.spyOn(storageRepo, 'getSettings').mockResolvedValue({
      ...realSettings,
      llmApiKey: 'sk-rate-limit-test',
      llmBaseUrl: 'http://127.0.0.1:9999/v1',
    });

    const fetchMock = vi.fn(
      async () => new Response('Too Many Requests', { status: 429 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const events: StreamEvent[] = [];
    await executeGrokChatTurn(
      {
        slug: 'chen-ye',
        messages: [{ role: 'user', content: '测试限流降级' }],
        thinkMode: false,
        deepSearch: false,
        skipPersistence: true,
      },
      (e) => events.push(e)
    );

    // 首次 + 最多 1 次重试 = 2 次调用
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const degradedEvt = events.find((e) => e.type === 'degraded');
    expect(degradedEvt).toBeDefined();
    if (degradedEvt && degradedEvt.type === 'degraded') {
      expect(degradedEvt.reason).toBe('rate_limited');
    }
    const replyEvt = events.find((e) => e.type === 'reply');
    expect(replyEvt).toBeDefined();
    if (replyEvt && replyEvt.type === 'reply') {
      expect(replyEvt.isDemoMode).toBe(true);
      expect(replyEvt.degradedReason).toBe('rate_limited');
    }
  });
});

describe('RUN-05: deep-search gateway key fallback', () => {
  it('falls back to process.env.LLM_API_KEY when settings.llmApiKey is empty', async () => {
    vi.stubEnv('LLM_API_KEY', 'sk-env-gateway-fallback-key');
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          answer: '最新测试搜索结果摘要',
          sources: [{ title: '来源A', url: 'https://example.com/a', snippet: '摘要A' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const resp = await performDeepSearch('今天有什么新闻', {
      searchProvider: 'gateway',
      llmBaseUrl: 'http://127.0.0.1:8000/v1',
      llmApiKey: '',
    });

    expect(resp.provider).toBe('gateway');
    expect(resp.results.length).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-env-gateway-fallback-key');
  });
});
