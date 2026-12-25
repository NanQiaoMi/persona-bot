import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createReader,
  messageSpeech,
  parsePrefs,
  pickVoice,
  speechChunks,
  speechText,
  usableVoices,
  voiceAccent,
  type VoiceInfo,
} from '@/lib/ui/read-aloud';
import type { ConversationMessage } from '@/lib/storage/types';

const voice = (name: string, lang: string, patch: Partial<VoiceInfo> = {}): VoiceInfo => ({
  name,
  lang,
  voiceURI: name,
  localService: true,
  default: false,
  ...patch,
});
const robot = voice('Eddy', 'zh-CN', { voiceURI: 'com.apple.eloquence.zh-CN.Eddy' });
const meijia = voice('Meijia', 'zh-TW');
const tingting = voice('Tingting', 'zh-CN');
const online = voice('Google 普通话', 'zh-CN', { localService: false });
const english = voice('Samantha', 'en-US', { default: true });
const all = [english, robot, online, meijia, tingting];

class FakeUtterance {
  voice: unknown = null;
  lang = '';
  rate = 1;
  volume = 1;
  onend?: () => void;
  onerror?: (e: { error: string }) => void;
  constructor(readonly text: string) {}
}

describe('声音', () => {
  it('只列本机中文声音，普通话排前、机器人腔排后；联网声音要自己打开', () => {
    expect(usableVoices(all, false).map((v) => v.name)).toEqual(['Tingting', 'Meijia', 'Eddy']);
    expect(usableVoices(all, true).map((v) => v.name)).toContain('Google 普通话');
    expect([tingting, meijia, voice('善怡', 'zh-HK'), voice('x', 'yue-CN')].map(voiceAccent)).toEqual(['普通话', '台湾', '粤语', '粤语']);
    expect(usableVoices([voice('a', 'zh_CN'), voice('b', 'cmn-Hans-CN'), voice('c', 'zho')], false)).toHaveLength(2);
  });

  it('选定的声音没有了、或关掉了联网声音，就退回本机默认；一个都没有就不读', () => {
    const prefs = (allowOnline: boolean, uri: string) => ({ allowOnline, personas: { a: { auto: true, rate: 1, voice: uri } } });
    expect(pickVoice(all, prefs(false, 'Meijia'), 'a')?.name).toBe('Meijia');
    expect(pickVoice(all, prefs(true, 'Google 普通话'), 'a')?.name).toBe('Google 普通话');
    expect(pickVoice(all, prefs(false, 'Google 普通话'), 'a')?.name).toBe('Tingting');
    expect(pickVoice([english, online], prefs(false, 'x'), 'a')).toBeNull();
  });

  it('默认关闭；存坏了的设置按默认处理', () => {
    expect(parsePrefs(null)).toEqual({ allowOnline: false, personas: {} });
    expect(parsePrefs('{坏')).toEqual({ allowOnline: false, personas: {} });
    expect(parsePrefs('{"allowOnline":1,"personas":{"a":{"auto":"yes","rate":99,"voice":3},"b":null}}')).toEqual({
      allowOnline: false,
      personas: { a: { auto: false, rate: 1 } },
    });
  });
});

describe('要读的文字', () => {
  it('去掉代码、网址、排版符号和表情，正文和数字留下', () => {
    expect(speechText('# 标题\n**好的**～😊 看 https://a.com/x?y=1，3~5 点\n```js\nrun()\n```\n- 第一条\n😂')).toBe(
      '标题\n好的 看 链接，3~5 点\n第一条'
    );
    expect(speechText('👍🏻🇨🇳')).toBe('');
  });

  it('长文切成短句，内容一个字不少', () => {
    const text = `${'今天天气很好，我们出去走走吧。'.repeat(12)}${'啊'.repeat(150)}`;
    const chunks = speechChunks(text);
    expect(chunks.every((c) => c.length <= 60)).toBe(true);
    expect(chunks.join('')).toBe(text);
    expect(speechChunks('😂')).toEqual([]);
  });

  it('连发的几条依次读，语音条里的话也读，不重复', () => {
    const card = { type: 'voice', caption: '晚安' } as NonNullable<ConversationMessage['mediaCards']>[number];
    expect(messageSpeech({ content: '在吗 睡了', bursts: ['在吗', '睡了'], mediaCards: [card] })).toBe('在吗\n睡了\n晚安');
    expect(messageSpeech({ content: '晚安', mediaCards: [card] })).toBe('晚安');
  });
});

describe('排队朗读', () => {
  const setup = () => {
    const spoken: FakeUtterance[] = [];
    const reading: Array<string | null> = [];
    const problems: string[] = [];
    const cancel = vi.fn();
    const reader = createReader({
      synth: { speak: (u) => void spoken.push(u as unknown as FakeUtterance), cancel },
      utterance: (t) => new FakeUtterance(t) as unknown as SpeechSynthesisUtterance,
      onChange: (id) => reading.push(id),
      onProblem: (code) => problems.push(code),
    });
    const add = (id: string, text: string) => reader.add({ id, text, voice: tingting, rate: 1.25 });
    return { spoken, reading, problems, cancel, reader, add };
  };

  it('一条读完才读下一条，按到达顺序', () => {
    const t = setup();
    t.add('1', '第一句\n第二句');
    t.add('2', '另一条');
    expect(t.spoken.map((u) => u.text)).toEqual(['第一句']);
    expect(t.spoken[0]).toMatchObject({ voice: tingting, lang: 'zh-CN', rate: 1.25 });
    t.spoken[0].onend!();
    t.spoken[1].onend!();
    t.spoken[2].onend!();
    expect(t.spoken.map((u) => u.text)).toEqual(['第一句', '第二句', '另一条']);
    expect(t.reading).toEqual(['1', '1', '2', null]);
  });

  it('停下后排着的都不再读；旧句子晚到的回调不影响新的', () => {
    const t = setup();
    t.add('1', '第一句');
    t.add('2', '第二条');
    t.reader.stop();
    expect(t.cancel).toHaveBeenCalledTimes(1);
    t.add('3', '新的');
    t.spoken[0].onerror!({ error: 'interrupted' });
    t.spoken[0].onend!();
    expect(t.spoken.map((u) => u.text)).toEqual(['第一句', '新的']);
    expect(t.reading.at(-1)).toBe('3');
    expect(t.problems).toEqual([]);
  });

  it('读不出来时清空队列并说明原因；没有可读的文字不排队', () => {
    const t = setup();
    expect(t.add('0', '😂')).toBe(false);
    t.add('1', '第一句');
    t.add('2', '第二条');
    t.spoken[0].onerror!({ error: 'not-allowed' });
    expect(t.problems).toEqual(['not-allowed']);
    expect(t.spoken).toHaveLength(1);
    expect(t.reading.at(-1)).toBeNull();
  });
});

describe('收到新消息', () => {
  const spoken: FakeUtterance[] = [];
  const cancel = vi.fn();
  const msg = (patch: Partial<ConversationMessage> = {}): ConversationMessage => ({
    id: 'm1',
    role: 'assistant',
    content: '到了吗',
    timestamp: '2026-12-24T00:00:00.000Z',
    ...patch,
  });
  const load = async () => {
    vi.resetModules();
    return import('@/lib/ui/read-aloud');
  };

  beforeEach(() => {
    spoken.length = 0;
    cancel.mockClear();
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      speechSynthesis: { getVoices: () => all, speak: (u: FakeUtterance) => spoken.push(u), cancel },
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  });
  afterEach(() => vi.unstubAllGlobals());

  const audible = () => spoken.filter((u) => u.volume > 0).map((u) => u.text);

  it('没打开时不读；打开后只读 TA 的，群聊按说话的人算', async () => {
    const m = await load();
    m.readNewMessage(msg(), 'a');
    expect(spoken).toEqual([]);

    m.setPersonaReadAloud('a', { auto: true });
    m.readNewMessage(msg({ role: 'user' }), 'a');
    m.readNewMessage(msg({ systemTip: true }), 'a');
    m.readNewMessage(msg({ fromBot: { slug: 'b', name: 'B' } }), 'a');
    expect(audible()).toEqual([]);
    m.readNewMessage(msg({ fromBot: { slug: 'a', name: 'A' } }), '');
    expect(audible()).toEqual(['到了吗']);
    expect(m.getReadingId()).toBe('m1');
    m.stopReading();
    expect(m.getReadingId()).toBeNull();
  });

  it('语音输入时不出声，结束后恢复；关掉自动朗读马上停', async () => {
    const m = await load();
    m.setPersonaReadAloud('a', { auto: true });
    m.setListening(true);
    m.readNewMessage(msg(), 'a');
    expect(audible()).toEqual([]);
    m.setListening(false);
    m.readNewMessage(msg(), 'a');
    m.setPersonaReadAloud('a', { auto: false });
    expect(cancel).toHaveBeenCalled();
    expect(m.getReadingId()).toBeNull();
  });

  it('点正在读的那条是停止，点别的是改读那条；设置刷新后还在', async () => {
    let m = await load();
    m.toggleReading('x', 'a', '一');
    m.toggleReading('y', 'a', '二');
    expect(m.getReadingId()).toBe('y');
    m.toggleReading('y', 'a', '二');
    expect(m.getReadingId()).toBeNull();
    m.setPersonaReadAloud('a', { voice: 'Meijia', rate: 1.5 });
    m = await load();
    m.toggleReading('z', 'a', '三');
    expect(spoken.at(-1)).toMatchObject({ rate: 1.5, voice: { name: 'Meijia' } });
  });
});
