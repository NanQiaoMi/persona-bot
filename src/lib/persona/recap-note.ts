/** 相处回顾里 TA 写的一句话。只在你点了之后才调用模型，写好存在 memory-state.json 里，和聊天一起清空、恢复与备份 */
import { buildMonthRecap, recapMonths, type MonthRecap } from '@/lib/chat/recap';
import { dayIn } from '@/lib/chat/time-zone';
import { chatCompletion, resolveLlmConfig } from '@/lib/llm/client';
import { parseMemoryItems } from '@/lib/persona/memory-items';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage, PersonaRecord, RecapNote } from '@/lib/storage/types';

export class RecapError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
  }
}

export interface RecapView {
  /** 聊过的月份，新的在前；空数组表示还没聊过 */
  months: string[];
  recap: MonthRecap | null;
  note: RecapNote | null;
}

const NOTE_MAX = 160;
const SAMPLE_MAX = 30;

async function loadPersona(slug: string): Promise<PersonaRecord> {
  const persona = await storageRepo.getPersona(slug);
  if (!persona || persona.isMaster || persona.slug === 'master-bot') throw new RecapError('角色不存在', 404);
  return persona;
}

const recapOf = (persona: PersonaRecord, all: ConversationMessage[], month: string, timeZone?: string) =>
  buildMonthRecap({
    month,
    all,
    memories: parseMemoryItems(persona.memoriesMd, persona.spec?.memoryStats),
    name: persona.name,
    timeZone,
  });

/** month 不给或那个月没聊过时，看最近聊过的那个月 */
export async function getRecap(slug: string, month?: string, timeZone?: string): Promise<RecapView> {
  const persona = await loadPersona(slug);
  const all = await storageRepo.getFullConversation(persona.slug);
  const months = recapMonths(all, timeZone);
  const picked = month && months.includes(month) ? month : months[0];
  if (!picked) return { months, recap: null, note: null };
  const { recaps } = await storageRepo.getMemoryState(persona.slug);
  return { months, recap: recapOf(persona, all, picked, timeZone), note: recaps?.[picked] ?? null };
}

/** 整个月里均匀取一些你说过的话 */
function sample(texts: string[]): string[] {
  if (texts.length <= SAMPLE_MAX) return texts;
  return Array.from({ length: SAMPLE_MAX }, (_, i) => texts[Math.floor((i * texts.length) / SAMPLE_MAX)]);
}

export function buildRecapPrompt(persona: PersonaRecord, recap: MonthRecap, said: string[]): string {
  const clip = (text: string, max = 60) => text.replace(/\s+/g, ' ').trim().slice(0, max);
  const lines = (items: string[]) => items.map((t) => `- ${t}`).join('\n') || '（无）';
  const { occupation, personalityTags, bio } = persona.profile;
  return [
    `你是「${persona.name}」。${occupation ? `职业：${occupation}。` : ''}${personalityTags?.length ? `性格：${personalityTags.slice(0, 5).join('、')}。` : ''}${bio ? clip(bio) : ''}`,
    `下面是 ${recap.month} 这个月对方和你聊天的情况。用你平时说话的口气，给对方写一两句回顾这个月的话。`,
    '要求：',
    '- 一共 20~70 字，像发给对方的一条消息，不要标题、引号、表情标签和换行',
    '- 只提下面写到的事，挑一两件具体的说；没写到的不要编，也不要猜原因和结果',
    '- 不要罗列数字，不要像年终总结，不要说教',
    '',
    `对方有 ${recap.activeDays} 天来找你说过话。`,
    `常提到：${recap.topics.map((t) => t.word).join('、') || '（无）'}`,
    `对方收藏的话：\n${lines(recap.favorites.slice(-6).map((f) => `${f.speaker}：${clip(f.snippet)}`))}`,
    `你新记住的事：\n${lines(recap.memories.slice(-8).map((m) => clip(m.text)))}`,
    `对方说过的一些话：\n${lines(said.map((t) => clip(t)))}`,
  ].join('\n');
}

/** 去掉内心戏、控制标记和包着的引号；拒答或空的返回空字符串 */
export function cleanRecapNote(raw: string): string {
  const text = (raw || '')
    .replace(/<(thought|think)>[\s\S]*?<\/\1>/gi, '')
    .replace(/\[\s*BURST\s*\]/gi, ' ')
    .replace(/[\[【]\s*[A-Z]{4,}\s*(?:[:：][^\]】]*)?[\]】]/g, '')
    .replace(/<[^<>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'「『“]+|["'」』”]+$/g, '')
    .trim();
  return text.length < 4 || /语言模型|作为(一个)?\s*AI|无法(生成|提供|完成)|临时聊天/i.test(text) ? '' : text.slice(0, NOTE_MAX);
}

export async function writeRecapNote(slug: string, month: string, timeZone?: string): Promise<RecapNote> {
  const persona = await loadPersona(slug);
  const all = await storageRepo.getFullConversation(persona.slug);
  if (!recapMonths(all, timeZone).includes(month)) throw new RecapError('这个月没有聊过天', 404);
  const llm = resolveLlmConfig(await storageRepo.getSettings());
  if (!llm.canCall) throw new RecapError('还没有连上模型，先去设置里填好再来', 409);

  const recap = recapOf(persona, all, month, timeZone);
  const day = dayIn(timeZone);
  const mine = all.filter((m) => m.role === 'user' && day(m.timestamp).startsWith(month));
  const said = mine.filter((m) => m.content?.trim());
  let text = '';
  try {
    text = cleanRecapNote(
      await chatCompletion(llm, [{ role: 'user', content: buildRecapPrompt(persona, recap, sample(said.map((m) => m.content))) }], {
        purpose: 'recap',
        temperature: 0.8,
        timeoutMs: 45_000,
      })
    );
  } catch (err) {
    console.warn('[recap] 没写成：', err instanceof Error ? err.message : err);
  }
  if (!text) throw new RecapError(`${persona.name} 这次没写出来，过会儿再试`, 502);

  const note: RecapNote = { text, at: new Date().toISOString() };
  const saved = await storageRepo.saveRecapNote(persona.slug, month, note, mine.map((m) => m.id));
  if (!saved) throw new RecapError('写的时候聊天被清空了，这句没有存', 409);
  return note;
}
