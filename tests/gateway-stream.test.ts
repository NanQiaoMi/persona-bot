import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { executeGrokChatTurn, mergeStreamDelta, splitLiveBursts } from '@/lib/grok/stream-orchestrator';
import { chatCompletion, resolveLlmConfig } from '@/lib/llm/client';
import { storageRepo } from '@/lib/storage/repository';
import chunks from './fixtures/gateway-snapshot-stream.json';

/** 录自真网关：模型自己联网时，整段累积文本会夹着短片段反复重发 */
const full = chunks.at(-1) || chunks.at(-2)!;
const merge = (list: string[]) => list.reduce((acc, c) => mergeStreamDelta(acc, c), '');

beforeEach(() => storageRepo.saveSettings({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9/v1' }));
afterEach(() => vi.restoreAllMocks());

it('重发的整段快照不会拼成几遍', () => {
  expect(merge(chunks)).toBe(full);
  // 停在重发到一半的地方也不重复
  for (let n = 6; n <= chunks.length; n += 1) {
    expect(merge(chunks.slice(0, n)).split('这个季节真的很有氛围').length, `第 ${n} 段`).toBeLessThanOrEqual(2);
  }
});

it('正常的增量里又说到开头那句，不会被当成快照丢掉前文', () => {
  const text = ['周末去哈尔滨看冰雕怎么样', '，我觉得可以。先订酒店，再买票，路上记得多穿一点，别冻着了', '周末去哈尔滨看冰雕', '，说走就走'];
  expect(merge(text)).toBe(text.join(''));
});

it('整轮回复里没有重复，也不露出引用和卡片标记', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    if (!JSON.parse(String(init?.body)).stream) return Response.json({ choices: [{ message: { content: '' } }] });
    const body = chunks.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const reply = await executeGrokChatTurn({
    slug: 'lu-xi', messages: [{ role: 'user', content: '周末想去哈尔滨看冰雕' }], thinkMode: false, deepSearch: false,
  });
  expect(reply.content.split('冰雪建筑').length).toBe(2);
  expect(reply.content).not.toMatch(/<|refs=|\*\*\*\*|Widget/);
});

it('网关一时忙时重试一次；其他错误不重试', async () => {
  const llm = resolveLlmConfig(await storageRepo.getSettings());
  const ask = () => chatCompletion(llm, [{ role: 'user', content: 'x' }], { purpose: 'memory' });
  const statuses = [502, 200, 400];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ choices: [{ message: { content: '好' } }] }, { status: statuses.shift() })
  );
  expect(await ask()).toBe('好');
  expect(spy).toHaveBeenCalledTimes(2);
  await expect(ask()).rejects.toThrow('400');
  expect(spy).toHaveBeenCalledTimes(3);
});

it('引用标记的空壳不显示', () => {
  expect(splitLiveBursts('别冻着\n\n[Cite: <Link ref="turn1search0"/>]\n\n[BURST] 几点出发？')).toEqual(['别冻着', '几点出发？']);
});

it('只剩星号的行不显示，正常的加粗和打码保留', () => {
  expect(splitLiveBursts('**<Badge>今年开园</Badge>**\n**<Map id="1"/>**\n**记得**多穿，别骂 s****')).toEqual(['**今年开园**\n\n**记得**多穿，别骂 s****']);
});

it.each([['空行', '', '\n\n'], ['心情标记', '', '[MOOD: 温柔]\n'], ['只有第一次带标记', '[MOOD: 温柔]\n', '\n']])('快照开头多出%s也认得出', (_name, first, lead) => {
  const a = '我觉得特别好啊，洱海很适合周末慢慢晃';
  const b = '\n\n尤其是傍晚，湖面被夕阳染成淡淡的金色，风吹过来好舒服\n\n不过别把行程排太满啦';
  const c = '\n\n而且现在冬天去也不错，白天阳光挺舒服，记得带件防风外套';
  const merged = merge([first + a, lead + a, b, lead + a + b, '\n\n而', '而', lead + a + b + '\n\n而', '而且现在冬', lead + a + b + c]);
  expect(splitLiveBursts(merged).join('\n')).toBe(a + b + c);
  if (first) expect(merged.startsWith(first)).toBe(true);
});
