/** 聊天的每一轮：从你刚说的话里记下、取消日子 */
import { randomUUID } from 'node:crypto';
import { captureDates, describeDate, isReminderRequest, type CapturedDates } from '@/lib/persona/dates';
import { storageRepo } from '@/lib/storage/repository';

export async function captureTurnDates(params: {
  slug: string;
  /** 这轮新存下的消息；重试时是空的，不会再记一遍 */
  fresh: Array<{ content: string; timestamp: string }>;
  /** 这轮所有消息的时间，重试时用来认出上次已记下的 */
  turnTimes: Array<string | undefined>;
  /** 连发几条合起来的整段话 */
  context: string;
}): Promise<CapturedDates> {
  const result: CapturedDates = { dates: [], added: [], removed: [] };
  result.dates = await storageRepo.updateDates(params.slug, (current) => {
    let dates = current;
    for (const m of params.fresh) {
      const said = new Date(m.timestamp);
      const step = captureDates(dates, m.content, Number.isNaN(said.getTime()) ? new Date() : said, randomUUID, params.context);
      dates = step.dates;
      result.added.push(...step.added);
      result.removed.push(...step.removed);
      result.problem = step.problem ?? result.problem;
    }
    return dates;
  });
  if (params.fresh.length === 0) {
    const times = params.turnTimes.flatMap((t) => (t && !Number.isNaN(Date.parse(t)) ? [new Date(t).toISOString()] : []));
    result.added = result.dates.filter((d) => d.source && times.includes(d.source.at));
  }
  return result;
}

/** 给你看的一句话提示：记下了什么、取消了什么 */
export function describeCapture(c: CapturedDates, now: Date): string {
  return [
    ...(c.added.length > 0 ? [`已记下：${c.added.map((d) => describeDate(d, now)).join('、')}`] : []),
    ...(c.removed.length > 0 ? [`已取消提醒：${c.removed.map((d) => `「${d.title}」`).join('、')}`] : []),
  ].join('；');
}

/** 群聊里不记提醒，别让 TA 乱答应 */
export function groupReminderHint(text: string): string {
  return isReminderRequest(text) ? '- 如果对方是想让你到时候提醒：群里你记不了，照实说，让对方单独找你说' : '';
}
