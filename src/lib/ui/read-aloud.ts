import type { ConversationMessage } from '@/lib/storage/types';
import { showToast } from './feedback';

/**
 * 朗读：只用浏览器自带的语音合成。声音跟设备走（每台电脑、手机装的都不一样），
 * 所以这些选择只存在当前浏览器里，不进服务端设置和备份。
 */
export interface PersonaReadAloud {
  /** TA 的新消息到了自动读；默认关 */
  auto: boolean;
  /** 选定的声音（voiceURI）；空着就由程序挑一个本机中文声音 */
  voice?: string;
  rate: number;
}

export interface ReadAloudPrefs {
  /** 允许用需要联网的声音；默认不允许，因为要读的文字会发给声音提供方 */
  allowOnline: boolean;
  personas: Record<string, PersonaReadAloud>;
}

export type VoiceInfo = Pick<SpeechSynthesisVoice, 'name' | 'lang' | 'voiceURI' | 'localService' | 'default'>;

export const READ_ALOUD_KEY = 'personabot-read-aloud';
export const RATES = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
const DEFAULT_PERSONA: PersonaReadAloud = { auto: false, rate: 1 };
const EMPTY_PREFS: ReadAloudPrefs = { allowOnline: false, personas: {} };

export function parsePrefs(raw: string | null): ReadAloudPrefs {
  try {
    const data = JSON.parse(raw || 'null');
    if (!data || typeof data !== 'object') return EMPTY_PREFS;
    const personas: ReadAloudPrefs['personas'] = {};
    for (const [slug, value] of Object.entries(data.personas ?? {})) {
      if (!value || typeof value !== 'object') continue;
      const { auto, voice, rate } = value as Record<string, unknown>;
      personas[slug] = {
        auto: auto === true,
        ...(typeof voice === 'string' && voice ? { voice } : {}),
        rate: RATES.includes(rate as number) ? (rate as number) : 1,
      };
    }
    return { allowOnline: data.allowOnline === true, personas };
  } catch {
    return EMPTY_PREFS;
  }
}

// ---- 声音 ----

const isChinese = (voice: VoiceInfo) => /^(zh|cmn|yue)([-_]|$)/i.test(voice.lang);
const isMandarin = (voice: VoiceInfo) => /^(zh|cmn)([-_]Hans)?([-_]CN)?$/i.test(voice.lang);
/** macOS / iOS 自带的一批机器人腔声音，能选，但不当默认 */
const isRobotic = (voice: VoiceInfo) => /eloquence/i.test(voice.voiceURI);

/** 可以选的中文声音，最适合当默认的排最前 */
export function usableVoices<V extends VoiceInfo>(voices: readonly V[], allowOnline: boolean): V[] {
  const score = (v: V) =>
    (v.localService ? 8 : 0) + (isRobotic(v) ? 0 : 4) + (isMandarin(v) ? 2 : 0) + (v.default ? 1 : 0);
  return voices
    .filter((v) => isChinese(v) && (allowOnline || v.localService))
    .sort((a, b) => score(b) - score(a));
}

/** 声音的口音，给人看的 */
export function voiceAccent({ lang }: VoiceInfo): string {
  if (/^yue|[-_]HK/i.test(lang)) return '粤语';
  return /[-_]TW/i.test(lang) ? '台湾' : '普通话';
}

/** 选定的声音这台设备没有（或联网声音已关掉）时，退回默认的那个 */
export function pickVoice<V extends VoiceInfo>(voices: readonly V[], prefs: ReadAloudPrefs, slug: string): V | null {
  const usable = usableVoices(voices, prefs.allowOnline);
  const wanted = prefs.personas[slug]?.voice;
  return usable.find((v) => v.voiceURI === wanted) ?? usable[0] ?? null;
}

// ---- 文字 ----

/** 去掉读出来没意义的东西：代码、网址、排版符号、表情 */
export function speechText(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g, '链接')
    .replace(/^\s*(#{1,6}|>|[-*+])\s+/gm, '')
    .replace(/[*`|]+/g, '')
    .replace(/(?<!\d)[~～]+|[~～]+(?!\d)/g, '')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f\u20e3]/gu, '')
    .replace(/[^\S\n]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line))
    .join('\n');
}

const CHUNK_LIMIT = 60;

/** 切成短句：有的浏览器一次读超过十几秒会自己断掉 */
export function speechChunks(text: string): string[] {
  const chunks: string[] = [];
  for (const line of speechText(text).split('\n')) {
    let current = '';
    // 句末标点优先，句子太长再按逗号，还长就硬切
    const pieces = (line.match(/[^。！？!?；;…]+[。！？!?；;…]*|[。！？!?；;…]+/g) ?? [])
      .flatMap((s) => (s.length > CHUNK_LIMIT ? (s.match(/[^，,、：:]+[，,、：:]*|[，,、：:]+/g) ?? [s]) : [s]))
      .flatMap((s) => {
        const chars = Array.from(s);
        return Array.from({ length: Math.ceil(chars.length / CHUNK_LIMIT) }, (_, i) =>
          chars.slice(i * CHUNK_LIMIT, (i + 1) * CHUNK_LIMIT).join('')
        );
      });
    for (const piece of pieces) {
      if (current && current.length + piece.length > CHUNK_LIMIT) {
        chunks.push(current);
        current = '';
      }
      current += piece;
    }
    if (current) chunks.push(current);
  }
  return chunks.filter((c) => /[\p{L}\p{N}]/u.test(c));
}

/** 一条消息要读的全部内容：几个气泡依次读，再加上语音条里的话 */
export function messageSpeech(msg: Pick<ConversationMessage, 'content' | 'bursts' | 'mediaCards'>): string {
  const texts = msg.bursts?.length ? msg.bursts : [msg.content];
  const voices = (msg.mediaCards ?? []).filter((c) => c.type === 'voice').map((c) => c.caption);
  return [...texts, ...voices.filter((v) => !texts.includes(v))].filter(Boolean).join('\n');
}

// ---- 播放 ----

export interface SpeechItem {
  id: string;
  text: string;
  voice: VoiceInfo;
  rate: number;
}

type Speech = Pick<SpeechSynthesis, 'speak' | 'cancel'>;

/** 排队读：先来的先读完；停下时后面排着的也一起取消 */
export function createReader(deps: {
  synth: Speech;
  utterance: (text: string) => SpeechSynthesisUtterance;
  onChange: (readingId: string | null) => void;
  onProblem: (code: string) => void;
}) {
  let queue: Array<{ item: SpeechItem; chunks: string[] }> = [];
  // 浏览器可能把没人引用的 utterance 回收掉，之后就收不到「读完了」
  let current: SpeechSynthesisUtterance | null = null;

  const next = () => {
    while (queue[0] && queue[0].chunks.length === 0) queue.shift();
    const head = queue[0];
    if (!head) {
      current = null;
      deps.onChange(null);
      return;
    }
    const utterance = deps.utterance(head.chunks.shift()!);
    current = utterance;
    utterance.voice = head.item.voice as SpeechSynthesisVoice;
    utterance.lang = head.item.voice.lang.replace('_', '-');
    utterance.rate = head.item.rate;
    // 停下之后，旧的那句还会回来报「被打断」，不理它
    utterance.onend = () => {
      if (current === utterance) next();
    };
    utterance.onerror = (event) => {
      if (current !== utterance) return;
      stop();
      if (event.error !== 'interrupted' && event.error !== 'canceled') deps.onProblem(event.error);
    };
    deps.onChange(head.item.id);
    deps.synth.speak(utterance);
  };

  const stop = () => {
    if (!current) return;
    queue = [];
    current = null;
    deps.synth.cancel();
    deps.onChange(null);
  };

  return {
    /** 返回 false 表示这段没有能读的内容 */
    add(item: SpeechItem): boolean {
      const chunks = speechChunks(item.text);
      if (chunks.length === 0) return false;
      queue.push({ item, chunks });
      if (!current) next();
      return true;
    },
    stop,
  };
}

// ---- 整个页面共用一份状态 ----

let prefs: ReadAloudPrefs | null = null;
let voices: readonly SpeechSynthesisVoice[] = [];
let readingId: string | null = null;
let reader: ReturnType<typeof createReader> | null = null;
let listening = false;
let primed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

const synth = () => (typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null);

const refreshVoices = () => {
  const latest = synth()?.getVoices() ?? [];
  // 每次拿到的都是新数组，内容没变就沿用旧的
  if (latest.length === voices.length && latest.every((v, i) => v.voiceURI === voices[i].voiceURI)) return;
  voices = latest;
  emit();
};

const onStorage = (event: StorageEvent) => {
  if (event.key !== READ_ALOUD_KEY) return;
  prefs = parsePrefs(event.newValue);
  emit();
};

export function subscribeReadAloud(listener: () => void): () => void {
  if (listeners.size === 0) {
    synth()?.addEventListener?.('voiceschanged', refreshVoices);
    window.addEventListener('storage', onStorage);
    // 刷新或关掉页面时，有的浏览器会接着读完
    window.addEventListener('pagehide', stopReading);
  }
  listeners.add(listener);
  refreshVoices();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    synth()?.removeEventListener?.('voiceschanged', refreshVoices);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pagehide', stopReading);
  };
}

export const readAloudSupported = () => Boolean(synth());
export const getReadingId = () => readingId;
export const getVoices = () => voices;

export function getReadAloudPrefs(): ReadAloudPrefs {
  if (!prefs) {
    try {
      prefs = parsePrefs(window.localStorage.getItem(READ_ALOUD_KEY));
    } catch {
      prefs = EMPTY_PREFS;
    }
  }
  return prefs;
}

export const personaReadAloud = (all: ReadAloudPrefs, slug: string) => all.personas[slug] ?? DEFAULT_PERSONA;

function savePrefs(next: ReadAloudPrefs): void {
  prefs = next;
  try {
    window.localStorage.setItem(READ_ALOUD_KEY, JSON.stringify(next));
  } catch {
    // 存不了就只在这次打开期间有效
  }
  emit();
}

export function setPersonaReadAloud(slug: string, patch: Partial<PersonaReadAloud>): void {
  const all = getReadAloudPrefs();
  // 换了声音、语速，或关掉自动朗读：正在读的先停
  stopReading();
  savePrefs({ ...all, personas: { ...all.personas, [slug]: { ...personaReadAloud(all, slug), ...patch } } });
  if (patch.auto) unlockSpeech();
}

export function setAllowOnlineVoices(allowOnline: boolean): void {
  stopReading();
  savePrefs({ ...getReadAloudPrefs(), allowOnline });
}

/** iPhone 等要先在点按时出过一次声，之后收到消息才能自动读：趁你点按时放一段无声的 */
export function unlockSpeech(): void {
  const engine = synth();
  if (primed || !engine || !Object.values(getReadAloudPrefs().personas).some((p) => p.auto)) return;
  primed = true;
  const silent = new SpeechSynthesisUtterance(' ');
  silent.volume = 0;
  engine.speak(silent);
}

export function stopReading(): void {
  reader?.stop();
}

/** 正在语音输入时不出声，免得把 TA 的话录进去 */
export function setListening(on: boolean): void {
  listening = on;
  if (on) stopReading();
}

const problemText = (code: string) =>
  code === 'not-allowed'
    ? '浏览器不让自动出声，在页面上点一下再试'
    : code === 'network'
      ? '这个声音需要联网，现在连不上'
      : '没读出来，可以在资料库「情绪」页换个声音';

function enqueue(id: string, slug: string, text: string): 'ok' | 'empty' | 'no-voice' {
  const engine = synth();
  if (!engine) return 'no-voice';
  refreshVoices();
  const all = getReadAloudPrefs();
  const voice = pickVoice(voices, all, slug);
  if (!voice) return 'no-voice';
  reader ??= createReader({
    synth: engine,
    utterance: (t) => new SpeechSynthesisUtterance(t),
    onChange: (next) => {
      if (next === readingId) return;
      readingId = next;
      emit();
    },
    onProblem: (code) => showToast(problemText(code), 'error'),
  });
  return reader.add({ id, text, voice, rate: personaReadAloud(all, slug).rate }) ? 'ok' : 'empty';
}

/** 你点了朗读：正在读这条就停下，否则马上改读这条 */
export function toggleReading(id: string, slug: string, text: string): void {
  const wasReading = readingId === id;
  stopReading();
  if (wasReading) return;
  const result = enqueue(id, slug, text);
  if (result === 'no-voice') {
    showToast(
      readAloudSupported() ? '没有找到本机中文声音，可以在系统设置里下载一个' : '这个浏览器不支持朗读',
      'error'
    );
  } else if (result === 'empty') showToast('这条没有可以读的文字', 'error');
}

/** 聊天里刚收到一条新消息：TA 开了自动朗读就排队读。只在消息实时到达时调用，加载旧记录不调用 */
export function readNewMessage(msg: ConversationMessage, chatSlug: string): void {
  if (msg.role !== 'assistant' || msg.systemTip || listening) return;
  const slug = msg.fromBot?.slug || chatSlug;
  if (!personaReadAloud(getReadAloudPrefs(), slug).auto) return;
  enqueue(msg.id, slug, messageSpeech(msg));
}
