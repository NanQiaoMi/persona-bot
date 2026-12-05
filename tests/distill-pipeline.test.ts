import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateSyntheticChat, PLANTED_EVENTS } from './fixtures/synthetic-chat';

const llmState = vi.hoisted(() => ({
  canCall: true,
  calls: [] as Array<{ system: string; user: string }>,
  handler: null as null | ((system: string, user: string, callIndex: number) => Promise<string> | string),
}));

vi.mock('@/lib/llm/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/llm/client')>();
  return {
    ...actual,
    resolveLlmConfig: (...args: Parameters<typeof actual.resolveLlmConfig>) => ({
      ...actual.resolveLlmConfig(...args),
      canCall: llmState.canCall,
    }),
    chatCompletion: vi.fn(async (_config: unknown, messages: Array<{ role: string; content: string }>) => {
      const system = String(messages[0]?.content ?? '');
      const user = String(messages[1]?.content ?? '');
      llmState.calls.push({ system, user });
      return llmState.handler ? llmState.handler(system, user, llmState.calls.length) : defaultHandler(system, user);
    }),
  };
});

const chatText = generateSyntheticChat();
const isMemoryMap = (system: string) => system.includes('共同记忆整理员');

/** 模拟模型：记忆分段只报出这段里真实埋着的事件，其它阶段返回固定文本 */
function defaultHandler(system: string, user: string): string {
  if (isMemoryMap(system)) {
    const items = PLANTED_EVENTS.filter((event) => user.includes(event.text)).map((event) => {
      const line = user.split('\n').find((row) => row.includes(event.text)) || '';
      return { date: line.slice(1, 11), event: `阿紫说：${event.text}`, importance: 4, quote: event.text };
    });
    return JSON.stringify(items);
  }
  if (system.includes('整理为结构清晰的')) return '# 共同记忆 — 阿紫\n\n我记得我们一起聊过很多事。';
  return `# 模拟输出\n芜湖，这是模型生成的一段内容。`;
}

beforeEach(() => {
  llmState.canCall = true;
  llmState.calls = [];
  llmState.handler = null;
});

async function load() {
  const { distillPersona } = await import('@/lib/persona/distiller');
  const { storageRepo } = await import('@/lib/storage/repository');
  const { loadCorpus, GROUNDED_MEMORY_HEADING } = await import('@/lib/persona/corpus');
  return { distillPersona, storageRepo, loadCorpus, GROUNDED_MEMORY_HEADING };
}

describe('蒸馏管线：有模型时', { timeout: 60_000 }, () => {
  it('模型调用 ≤ 17 次、记忆 map ≤ 12 次，记忆和 few-shot 都来自真实记录', async () => {
    const { distillPersona, GROUNDED_MEMORY_HEADING } = await load();
    const stageEvents: string[] = [];
    const result = await distillPersona(
      { name: '在线蒸馏', targetSpeaker: '阿紫', chatLogText: chatText },
      { onStage: (stage) => stageEvents.push(`${stage.id}:${stage.status}:${stage.detail || ''}`) }
    );

    const mapCalls = llmState.calls.filter((call) => isMemoryMap(call.system));
    expect(mapCalls.length).toBeGreaterThan(1);
    expect(mapCalls.length).toBeLessThanOrEqual(12);
    expect(llmState.calls.length).toBeLessThanOrEqual(17);
    expect(result.isLiveLLM).toBe(true);

    // 画像 / 分析 / 人设三步读到了统计、口头禅、原话和真实对话对
    const profileCall = llmState.calls[0].user;
    expect(profileCall).toContain('【真实聊天记录统计】');
    expect(profileCall).toMatch(/「芜湖」\(\d+\)/);
    expect(profileCall).toContain('【真实对话片段');

    const memories = result.persona.memoriesMd;
    expect(memories).toContain(GROUNDED_MEMORY_HEADING);
    for (const event of PLANTED_EVENTS) expect(memories).toContain(event.text);
    expect(Object.keys(result.persona.spec?.memoryStats || {}).length).toBeGreaterThanOrEqual(PLANTED_EVENTS.length);

    const shots = result.persona.spec?.mind?.fewShotExamples || [];
    expect(shots.length).toBeLessThanOrEqual(8);
    expect(shots[0]?.source).toBe('chatlog');
    expect(result.persona.spec?.userImpression?.nickname).toBe('笨蛋');
    expect(result.persona.spec?.fingerprint?.avgBubblesPerTurn).toBeGreaterThan(1);

    expect(result.stageLog.map((stage) => stage.id)).toEqual([
      'parse',
      'profile',
      'analysis',
      'persona',
      'memories',
      'soul',
      'save',
    ]);
    expect(result.stageLog.every((stage) => stage.status === 'done')).toBe(true);
    expect(stageEvents.some((event) => /^memories:running:已读完第 \d+\/\d+ 段聊天$/.test(event))).toBe(true);
  });

  it('某一段记忆提取失败时整体仍成功，并带上提示', async () => {
    const { distillPersona } = await load();
    let failed = false;
    llmState.handler = (system, user) => {
      if (isMemoryMap(system) && !failed) {
        failed = true;
        throw new Error('LLM HTTP 504');
      }
      return defaultHandler(system, user);
    };
    const result = await distillPersona({ name: '部分失败', targetSpeaker: '阿紫', chatLogText: chatText });
    expect(result.isLiveLLM).toBe(true);
    expect(result.warnings.join('\n')).toMatch(/有 1\/\d+ 段聊天的共同记忆提取失败，已跳过/);
  });

  it('中止后不再调用模型，也不保存角色', async () => {
    const { distillPersona, storageRepo } = await load();
    const controller = new AbortController();
    llmState.handler = (system, user, callIndex) => {
      if (callIndex === 2) controller.abort();
      return defaultHandler(system, user);
    };
    await expect(
      distillPersona({ name: '中止测试', targetSpeaker: '阿紫', chatLogText: chatText }, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(llmState.calls.length).toBe(2);
    expect(await storageRepo.getPersona('中止测试')).toBeNull();
  });

  it('模型全部失败时改走离线蒸馏，并提示', async () => {
    const { distillPersona } = await load();
    llmState.handler = () => {
      throw new Error('ECONNREFUSED');
    };
    const result = await distillPersona({ name: '模型挂了', targetSpeaker: '阿紫', chatLogText: chatText });
    expect(result.isLiveLLM).toBe(false);
    expect(result.warnings).toContain('模型调用失败，已改用离线规则蒸馏');
    expect(result.stageLog.find((stage) => stage.id === 'profile')?.status).toBe('failed');
    expect(result.stageLog.find((stage) => stage.id === 'offline')?.status).toBe('done');
  });
});

describe('蒸馏管线：离线（没有模型）', { timeout: 60_000 }, () => {
  it('人设用真实口头禅和原话，记忆只写记录里能找到的东西，语料包存到本机', async () => {
    llmState.canCall = false;
    const { distillPersona, loadCorpus } = await load();
    const result = await distillPersona({ name: '离线蒸馏', targetSpeaker: '阿紫', chatLogText: chatText });
    expect(llmState.calls).toHaveLength(0);
    expect(result.isLiveLLM).toBe(false);

    const persona = result.persona.personaMd;
    expect(persona).toContain('「芜湖」');
    expect(persona).toContain('真实对话片段');
    expect(persona).not.toContain('看我心情');

    const memories = result.persona.memoriesMd;
    const dates = Array.from(memories.matchAll(/\[(\d{4}-\d{2}-\d{2})\]/g)).map((match) => match[1]);
    expect(dates.length).toBeGreaterThan(0);
    for (const date of dates) expect(chatText).toContain(date);
    const quotes = Array.from(memories.matchAll(/「([^」]+)」/g)).map((match) => match[1]);
    expect(quotes.length).toBeGreaterThan(0);
    for (const quote of quotes) expect(chatText).toContain(quote);
    expect(memories).not.toContain('故事起点');

    const shots = result.persona.spec?.mind?.fewShotExamples || [];
    expect(shots.length).toBeGreaterThan(0);
    expect(shots.every((shot) => shot.source === 'chatlog')).toBe(true);
    expect(result.persona.spec?.fingerprint?.source).toBe('chatlog');
    expect(result.persona.spec?.userImpression?.nickname).toBe('笨蛋');

    const corpus = await loadCorpus(result.persona.slug);
    expect(corpus?.targetName).toBe('阿紫');
    expect(result.stageLog.map((stage) => stage.id)).toEqual(['parse', 'offline', 'save']);
  });

  it('没有聊天记录时沿用原来的模板，不写语料包', async () => {
    llmState.canCall = false;
    const { distillPersona, loadCorpus } = await load();
    const result = await distillPersona({ name: '无记录离线', personalityInfo: 'ENFP 话痨' });
    expect(result.persona.personaMd).toContain('Layer 2');
    expect(result.chatStats).toBeUndefined();
    expect(await loadCorpus(result.persona.slug)).toBeNull();
    expect(result.warnings).toEqual([]);
  });
});
