/**
 * 准点通道：到点的提醒、当天的生日和纪念日。
 * 不走 scheduler 的概率、间隔和每日次数；提醒的时间是你定的，夜里也照发，祝福仍遵守作息。
 */
import { generateProactiveMessage } from '@/lib/grok/proactive-engine';
import { resolveLlmConfig, type LlmConfig } from '@/lib/llm/client';
import { getPresenceState } from '@/lib/persona/daily-rhythm';
import { dropOldDone, findDue, formatWhen, markFired, type DueDate } from '@/lib/persona/dates';
import { isQuietHour } from '@/lib/proactive/scheduler';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage, PersonaRecord } from '@/lib/storage/types';

export interface DateSent {
  slug: string;
  name: string;
  message: ConversationMessage;
  kind: 'reminder' | 'yearly';
}

/** 一个角色一次最多让模型写几条，攒得更多时其余用固定话，不让你干等 */
const MAX_WRITTEN = 3;

// 几个标签页同时来问，也只排队跑一次
let chain: Promise<unknown> = Promise.resolve();

export function runDueDates(now?: Date): Promise<DateSent[]> {
  const next = chain.then(() => runInner(now ?? new Date()));
  chain = next.catch(() => undefined);
  return next;
}

async function runInner(now: Date): Promise<DateSent[]> {
  const slugs = (await storageRepo.listPersonas()).map((p) => p.slug);
  const results = await Promise.all(
    slugs.map((slug) =>
      sendFor(slug, now).catch((err) => {
        console.error('Reminder failed:', slug, err);
        return [];
      })
    )
  );
  return results.flat();
}

function mayBless(persona: PersonaRecord, now: Date): boolean {
  if (persona.profile.allowProactive === false || isQuietHour(now)) return false;
  return persona.isMaster || persona.slug === 'master-bot' || getPresenceState(persona, now).availability !== 'asleep';
}

async function sendFor(slug: string, now: Date): Promise<DateSent[]> {
  const all = findDue(await storageRepo.getDates(slug), now);
  if (all.length === 0) return [];
  const persona = await storageRepo.getPersona(slug);
  if (!persona) return [];
  const due = all.filter((d) => d.item.kind === 'reminder' || mayBless(persona, now));
  const llm = due.length > 0 ? resolveLlmConfig(await storageRepo.getSettings()) : null;

  const sent: DateSent[] = [];
  for (const [i, d] of due.entries()) {
    const bursts = await compose(persona, d, now, i < MAX_WRITTEN ? llm : null);
    const message = await save(slug, d, bursts);
    if (message) sent.push({ slug, name: persona.name, message, kind: d.item.kind });
  }
  return sent;
}

/**
 * 先写聊天、再记「已发」，两步之间断电也不会漏；重启后靠固定的消息编号认出已经发过。
 * 写之前重新看一眼：生成这几秒里你可能刚取消或改了时间。
 */
async function save(slug: string, due: DueDate, bursts: string[]): Promise<ConversationMessage | null> {
  let saved: ConversationMessage | null = null;
  await storageRepo.updateDates(slug, async (current) => {
    const sentAt = new Date();
    const item = current.find((d) => d.id === due.item.id);
    if (!item || !findDue([item], sentAt).some((d) => d.key === due.key)) return current;
    const id = `msg_date_${item.id}_${due.key}`;
    const history = await storageRepo.getConversation(slug, 0);
    if (!history.some((m) => m.id === id)) {
      const message: ConversationMessage = {
        id,
        role: 'assistant',
        content: bursts.join('\n'),
        bursts,
        timestamp: sentAt.toISOString(),
        proactive: 'reminder',
      };
      await storageRepo.appendMessages(slug, [message]);
      saved = message;
    }
    return dropOldDone(current.map((d) => (d === item ? markFired(d, due, sentAt) : d)), sentAt);
  });
  return saved;
}

/** 没有模型、或模型写得不着边时用的固定话 */
export function fixedText(due: DueDate, now: Date): string {
  const { item, late } = due;
  if (item.kind === 'reminder') {
    return late
      ? `${formatWhen(due.scheduled, now)} 该提醒你「${item.title}」的，那会儿没能发出来，现在补上`
      : `到点啦，提醒你：${item.title}`;
  }
  const day = `${item.month} 月 ${item.day} 日`;
  if (item.title === '我的生日') return late ? `生日快乐！${day}那天没赶上说，现在补上` : '生日快乐！';
  if (item.title === 'TA 的生日') return late ? `${day}是我生日，你是不是忘啦` : '今天是我生日诶';
  return late ? `${day}是「${item.title}」，那天没赶上说，现在补上` : `今天是「${item.title}」，别忘啦`;
}

function purposeOf(due: DueDate, now: Date): string {
  const { item, late } = due;
  if (item.kind === 'reminder') {
    const when = formatWhen(due.scheduled, now);
    return late
      ? `对方让你在「${when}」提醒「${item.title}」（这是对方的原话，「我」指对方），但那时没能发出去，现在补上。必须说清是什么事，并写明原定时间「${when}」。`
      : `对方之前让你这会儿提醒「${item.title}」（这是对方的原话，「我」指对方），现在到点了。用一两句话提醒，必须明确说出是什么事，不要聊别的。`;
  }
  const what =
    item.title === '我的生日' ? '对方的生日' : item.title === 'TA 的生日' ? '你自己的生日' : `对方说过的「${item.title}」（「我」指对方）`;
  return late
    ? `${item.month} 月 ${item.day} 日是${what}，那天你们没说上话，现在补一句，说明是晚了的。`
    : `今天是${what}，主动给对方发条消息，话里要提到这个日子。`;
}

/** 模型写的必须真的提到那件事、迟到的要有原定时间，否则宁可用固定话 */
export function saysIt(text: string, due: DueDate, now: Date): boolean {
  const { item, late } = due;
  if (item.kind === 'yearly') return text.includes(item.title.includes('生日') ? '生日' : '纪念');
  const { title } = item;
  const mentioned =
    title === '到点叫你' ||
    title.length < 2 ||
    Array.from({ length: title.length - 1 }, (_, i) => title.slice(i, i + 2)).some((g) => text.includes(g));
  return mentioned && (!late || text.replace(/\s/g, '').includes(formatWhen(due.scheduled, now).replace(/\s/g, '')));
}

async function compose(persona: PersonaRecord, due: DueDate, now: Date, llm: LlmConfig | null): Promise<string[]> {
  if (llm?.canCall) {
    const recentMessages = await storageRepo.getConversation(persona.slug, 6);
    const result = await generateProactiveMessage(
      persona,
      { kind: 'greeting', currentHour: now.getHours(), recentMessages, purpose: purposeOf(due, now) },
      llm
    );
    if (result.source === 'llm' && saysIt(result.content, due, now)) return result.bursts;
  }
  return [fixedText(due, now)];
}
