import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { draftKey, readDrafts, writeDraft } from '@/lib/chat/drafts';
import { executeGroupTurn } from '@/lib/group/group-orchestrator';
import { executeGrokChatTurn, type StreamEvent } from '@/lib/grok/stream-orchestrator';
import {
  UpstreamLlmError,
  classifyUpstreamError,
  degradedNoticeForReason,
  needsSettingsFix,
} from '@/lib/llm/upstream-error';
import { buildConversationStarters } from '@/lib/persona/starters';
import { storageRepo } from '@/lib/storage/repository';
import { confirmDialog, getFeedbackState, settleConfirm, showToast, TOAST_DURATION_MS } from '@/lib/ui/feedback';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function memoryStorage(initial?: string) {
  let value: string | null = initial ?? null;
  return { getItem: () => value, setItem: (_k: string, v: string) => void (value = v) };
}

describe('草稿按聊天分别保存', () => {
  it('群聊与主 bot 不共用草稿', () => {
    expect(draftKey({ slug: 'master-bot', groupId: 'g1' })).not.toBe(draftKey({ slug: 'master-bot', groupId: null }));
  });

  it('只改自己那条，清空即删除', () => {
    const s = memoryStorage();
    writeDraft('a', '你好', s);
    writeDraft('b', '在吗', s);
    writeDraft('a', '', s);
    expect(readDrafts(s)).toEqual({ b: '在吗' });
  });

  it('数据损坏或存储写不进去都不报错，并只留最近 50 条', () => {
    expect(readDrafts(memoryStorage('{坏的'))).toEqual({});
    expect(readDrafts(memoryStorage('{"a":1,"b":"ok"}'))).toEqual({ b: 'ok' });
    expect(() =>
      writeDraft('a', 'x', { getItem: () => null, setItem: () => { throw new Error('quota'); } })
    ).not.toThrow();
    const s = memoryStorage();
    for (let i = 0; i < 55; i += 1) writeDraft(`k${i}`, 'x', s);
    expect(Object.keys(readDrafts(s))).toHaveLength(50);
    expect(readDrafts(s).k54).toBe('x');
    expect(readDrafts(s).k0).toBeUndefined();
  });
});

describe('连不上模型时说清原因', () => {
  const failed = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

  it.each([
    [failed('ECONNREFUSED'), 'unreachable'],
    [failed('ENOTFOUND'), 'unreachable'],
    // 说到一半断开不算「没打开」
    [failed('UND_ERR_SOCKET'), 'upstream_error'],
    [new UpstreamLlmError('x', 401), 'auth_failed'],
    [new UpstreamLlmError('x', 404, '{"error":{"message":"The model `abc` does not exist"}}'), 'model_not_found'],
    [new UpstreamLlmError('x', 503, '{"error":{"code":"model_not_found"}}'), 'model_not_found'],
    [new UpstreamLlmError('x', 400, '模型不存在'), 'model_not_found'],
    [new UpstreamLlmError('x', 400, 'messages too long'), 'upstream_error'],
    [new UpstreamLlmError('x', 404, '<html>Not Found</html>'), 'bad_endpoint'],
    [new UpstreamLlmError('x', 429), 'rate_limited'],
  ])('%s → %s', (err, reason) => {
    expect(classifyUpstreamError(err)).toBe(reason);
  });

  it('提示里有地址和模型名，但不带地址中的账号密码', () => {
    const llm = { baseUrl: 'http://user:pass@127.0.0.1:8000/v1?key=abc', model: 'gpt-x', isLocalGateway: true };
    const text = degradedNoticeForReason('unreachable', llm);
    expect(text).toContain('127.0.0.1:8000');
    expect(text).not.toMatch(/pass|abc/);
    expect(degradedNoticeForReason('model_not_found', llm)).toContain('gpt-x');
    expect(needsSettingsFix('unreachable')).toBe(true);
    expect(needsSettingsFix('rate_limited')).toBe(false);
  });

  async function withBrokenGateway() {
    await storageRepo.listPersonas();
    const settings = await storageRepo.getSettings();
    vi.spyOn(storageRepo, 'getSettings').mockResolvedValue({
      ...settings,
      llmApiKey: 'sk-test',
      llmBaseUrl: 'http://127.0.0.1:9999/v1',
    });
    vi.stubGlobal('fetch', vi.fn(async () => { throw failed('ECONNREFUSED'); }));
  }

  it('单聊：网关没开时上报 unreachable', async () => {
    await withBrokenGateway();
    const events: StreamEvent[] = [];
    await executeGrokChatTurn(
      { slug: 'chen-ye', messages: [{ role: 'user', content: '在吗' }], thinkMode: false, deepSearch: false, skipPersistence: true },
      (e) => events.push(e)
    );
    expect(events.find((e) => e.type === 'degraded')).toMatchObject({ reason: 'unreachable' });
  });

  it('群聊：同样会提示，且一轮只提示一次', async () => {
    await withBrokenGateway();
    const group = await storageRepo.createGroup({ name: '测试群', memberSlugs: ['chen-ye', 'lu-xi'] });
    const events: StreamEvent[] = [];
    await executeGroupTurn({ groupId: group.id, userText: '大家都在吗 @所有人', shouldSkipDelays: () => true }, (e) =>
      events.push(e)
    );
    expect(events.filter((e) => e.type === 'degraded')).toHaveLength(1);
  }, 20_000);
});

describe('开场建议按性格生成', () => {
  const titles = (profile: object, defaultMode = 'authentic') =>
    buildConversationStarters({ profile: { personalityTags: [], ...profile }, defaultMode: defaultMode as never }).map((s) => s.title);

  it('永远是 3 条且不重复，没写性格也有', () => {
    for (const mode of ['authentic', 'fun', 'companion', 'analytical']) {
      expect(new Set(titles({}, mode)).size).toBe(3);
    }
    expect(titles({ basicPersonality: '毒舌傲娇温柔理性沉稳' })).toHaveLength(3);
  });

  it('不同性格给不同建议，主人写的性格优先于标签', () => {
    expect(titles({ basicPersonality: '毒舌损友', personalityTags: ['温柔倾听'] }).slice(0, 2)).toEqual([
      '让 TA 损我两句',
      '跟 TA 说说今天的累',
    ]);
  });

  it('「不温柔」这类否定说法不算', () => {
    expect(titles({ basicPersonality: '一点都不温柔，但是很幽默' })).not.toContain('跟 TA 说说今天的累');
    expect(titles({ basicPersonality: '一点都不温柔，但是很幽默' })[0]).toBe('让 TA 损我两句');
  });
});

describe('应用内确认弹窗与轻提示', () => {
  it('返回用户的选择；新弹窗会取消上一个', async () => {
    const first = confirmDialog({ title: 'A' });
    const second = confirmDialog({ title: 'B' });
    await expect(first).resolves.toBe(false);
    expect(getFeedbackState().confirm?.title).toBe('B');
    settleConfirm(true);
    await expect(second).resolves.toBe(true);
    expect(getFeedbackState().confirm).toBeNull();
  });

  it('轻提示到点自动消失', () => {
    vi.useFakeTimers();
    showToast('已复制');
    expect(getFeedbackState().toast?.text).toBe('已复制');
    vi.advanceTimersByTime(TOAST_DURATION_MS);
    expect(getFeedbackState().toast).toBeNull();
  });

  it('src 里不再使用浏览器原生弹窗', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (/\.tsx?$/.test(entry.name) && /(?<![\w.])(?:window\.)?(?:alert|confirm|prompt)\(/.test(fs.readFileSync(file, 'utf8'))) {
          offenders.push(file);
        }
      }
    };
    walk('src');
    expect(offenders).toEqual([]);
  });
});
