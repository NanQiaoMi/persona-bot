import { afterEach, expect, it, vi } from 'vitest';
import { consolidatePersonaEvolution } from '@/lib/persona/evolution';
import { extractMemorableFactFromTurn } from '@/lib/persona/auto-memory';
import { isUserQuote, memoriesWithEvidence } from '@/lib/persona/memory-evidence';
import { BUILTIN_PRESETS } from '@/lib/persona/presets';
import { storageRepo } from '@/lib/storage/repository';

afterEach(() => vi.unstubAllGlobals());

const SAID = ['跟你说个事，我对花生过敏，很严重那种', '还有我下个月搬去成都', '好呀'];

it('原话核对：标点、连着几句、省略中间都认；编的和太短的不认', () => {
  for (const q of ['我对花生过敏', '“我对花生过敏，很严重那种。”', '很严重那种 还有我下个月搬去成都', '我对花生过敏……下个月搬去成都', '好呀！', '用户: 跟你说个事，我对花生过敏，很严重那种', '用户：我对花生过敏\n用户：还有我下个月搬去成都']) {
    expect(isUserQuote(q, SAID), q).toBe(true);
  }
  for (const q of ['', '……', '花生', '我也喜欢海边木栈道', '我对花生过敏……我也喜欢冰手冲', '用户: ', '用户: 我也喜欢冰手冲', '鹿汐: 我对花生过敏']) {
    expect(isUserQuote(q, SAID), q).toBe(false);
  }
});

it('没附原话、格式不对的条目不要，也不会报错', () => {
  expect(memoriesWithEvidence(['纯文字', null, 3, { text: '只有内容' }, { text: 1, quote: '我对花生过敏' }, { text: '花生过敏', quote: '我对花生过敏' }], SAID)).toEqual([{ text: '花生过敏', quote: '我对花生过敏' }]);
  expect(memoriesWithEvidence('不是数组', SAID)).toEqual([]);
});

it('角色设定里自带的喜好：不发给模型，模型硬要写也记不进去；聊过的照常记下', async () => {
  const slug = 'lu-xi';
  await storageRepo.listPersonas();
  const preset = BUILTIN_PRESETS.find((p) => p.slug === slug)!;
  expect(preset.memoriesMd).toContain('海边木栈道');
  await storageRepo.updatePersona(slug, (p) => ({
    ...p,
    memoriesMd: `${preset.memoriesMd}\n\n## 4. 对话自动沉淀的长期记忆\n- [2026/12/1] 用户养了一只橘猫\n`,
  }));
  const at = new Date().toISOString();
  await storageRepo.saveConversation(slug, [
    { id: 'm1', role: 'user', content: '我对花生过敏，很严重那种', timestamp: at },
    { id: 'm2', role: 'assistant', content: '记住了，我最近迷上了胶片', timestamp: at },
  ]);
  await storageRepo.saveSettings({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9/v1' });
  let prompt = '';
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    prompt = JSON.parse(String(init?.body)).messages[1].content;
    return Response.json({ choices: [{ message: { content: JSON.stringify({ memories: [
      { text: '用户对花生严重过敏', quote: '我对花生过敏' },
      { text: '共同喜欢蓝调时刻、海边木栈道', quote: '都喜欢日落前后的蓝调时刻' },
      { text: '共同迷上了胶片', quote: '我最近迷上了胶片' },
    ] }) } }] });
  }));
  const result = await consolidatePersonaEvolution(slug, { force: true });
  expect(result.usedLLM).toBe(true);
  expect(prompt).not.toContain('木栈道');
  expect(prompt).toContain('用户养了一只橘猫');
  expect(result.addedMemories.join()).toContain('花生');
  expect(result.addedMemories.join()).not.toMatch(/木栈道|胶片/);
});

it('说了自己过敏，不靠模型也会记下；问句、否定和说别人的不算', () => {
  expect(extractMemorableFactFromTurn('跟你说个事，我对花生过敏，很严重那种')).toBe('偏好习惯：我对花生过敏');
  expect(extractMemorableFactFromTurn('其实我从小就对海鲜过敏')).toContain('对海鲜过敏');
  for (const s of ['你是不是对花生过敏啊', '我妹妹对花生过敏来着', '我对花生不过敏的哦', '我对花生过敏吗你还记得', '你对花生过敏吗']) {
    expect(extractMemorableFactFromTurn(s), s).toBeNull();
  }
});
