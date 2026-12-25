import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createStreamMerger, executeGrokChatTurn, splitLiveBursts } from '@/lib/grok/stream-orchestrator';
import { chatCompletion, resolveLlmConfig } from '@/lib/llm/client';
import { SELF_SEARCH_TONE_PROMPT } from '@/lib/persona/prompts';
import { storageRepo } from '@/lib/storage/repository';
import chunks from './fixtures/gateway-snapshot-stream.json';
import chunks2 from './fixtures/gateway-snapshot-stream-2.json';

/** 录自真网关：模型自己联网时，整段累积文本会夹着短片段反复重发 */
const full = chunks.at(-1) || chunks.at(-2)!;
const merge = (list: string[]) => {
  const push = createStreamMerger();
  return list.reduce((_, c) => push(c), '');
};

beforeEach(() => storageRepo.saveSettings({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9/v1' }));
afterEach(() => vi.restoreAllMocks());

it('重发的整段快照不会拼成几遍', () => {
  expect(merge(chunks)).toBe(full);
  // 停在重发到一半的地方也不重复
  for (let n = 6; n <= chunks.length; n += 1) {
    expect(merge(chunks.slice(0, n)).split('这个季节真的很有氛围').length, `第 ${n} 段`).toBeLessThanOrEqual(2);
  }
});

it('整段重发比已收到的短很多时也认得出（第二份真网关录音）', () => {
  expect(merge(chunks2)).toBe(chunks2.reduce((a, c) => (c.length > a.length ? c : a), ''));
});

/** 固定种子的随机数，结果可重现 */
const seeded = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

it('各种切法：重发的流还原成原文，普通的流一个字不少', () => {
  const texts = [full, chunks2.at(-1)!, '我觉得可以。我觉得行。哈哈哈哈哈哈哈哈哈哈哈哈哈哈哈哈笑死，我觉得可以，我觉得真的可以，周末就去吧，别再犹豫了'];
  const bad: string[] = [];
  for (let seed = 1; seed <= 300; seed += 1) {
    const rand = seeded(seed);
    const text = texts[seed % texts.length];
    const max = 2 + Math.floor(rand() * 45);
    const parts: string[] = [];
    for (let i = 0; i < text.length; ) {
      const n = 1 + Math.floor(rand() * max);
      parts.push(text.slice(i, i + n));
      i += n;
    }
    if (merge(parts) !== text) bad.push(`普通 ${seed}`);
    // 网关的样子：新的一段先发，再发「到上一段为止的整段」和这一段
    const resent: string[] = [];
    parts.forEach((part, i) => resent.push(part, parts.slice(0, i).join(''), part));
    if (merge([...resent.filter(Boolean), text, text]) !== text) bad.push(`重发 ${seed}`);
  }
  expect(bad).toEqual([]);
});

it('正常的增量里又说到开头那句，不会被当成快照丢掉前文', () => {
  const text = ['周末去哈尔滨看冰雕怎么样', '，我觉得可以。先订酒店，再买票，路上记得多穿一点，别冻着了', '周末去哈尔滨看冰雕', '，说走就走'];
  expect(merge(text)).toBe(text.join(''));
});

it('整轮回复里没有重复，也不露出引用和卡片标记', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const sent = JSON.parse(String(init?.body));
    if (sent.stream) expect(sent.messages[0].content.endsWith(SELF_SEARCH_TONE_PROMPT)).toBe(true);
    if (!sent.stream) return Response.json({ choices: [{ message: { content: '' } }] });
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

it('卡片连同只为它写的小标题一起去掉，正常的话不受影响', () => {
  // 前两段录自真网关
  const text = [
    '再慢慢逛到喜洲', '', '攻略参考：<Link ref="turn1search0" title="洱海两日游路线"/>', '',
    '等天黑再拍冰雕', '', '<text color="secondary" size="xs">推荐地点</text>', '<MapWidgetV3 points={[{"ref":"turn1business1"}]}/>', '',
    '### 景区位置', '', '<MapWidgetV3 points={[{"ref":"turn1business2"}]} title="位置" />', '',
    '还有个小提醒：', '多穿点 <Cite refs={["turn1search0"]}/>', '',
    '那就这么定了', '<AsyncImageGroup query={["a"]} layout="bento"/>', '我请客',
  ].join('\n');
  expect(splitLiveBursts(text)[0].split(/\n+/).map((l) => l.trim())).toEqual([
    '再慢慢逛到喜洲', '等天黑再拍冰雕', '还有个小提醒：', '多穿点', '那就这么定了', '我请客',
  ]);
});

it('地名这类实体去掉标记后留下名字', () => {
  expect(splitLiveBursts('**10:00｜<Entity ref="turn1business12" value="中央大街"/>**\n<Entity value="防洪纪念塔" category="poi"/>也去')[0])
    .toBe('**10:00｜中央大街**\n防洪纪念塔也去');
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
