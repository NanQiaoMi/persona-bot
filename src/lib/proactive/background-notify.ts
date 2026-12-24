import type { OutreachLogEntry } from '@/lib/proactive/scheduler';

/** 后台提醒：你没在看页面时，TA 也能主动发消息，并用系统通知告诉你。前后端共用的纯函数 */
export interface BackgroundNotifySettings {
  enabled: boolean;
  /** 免打扰的起止整点（0–23）；相同表示不设免打扰 */
  quietStart: number;
  quietEnd: number;
  /** 后台主动消息每天最多几条（所有角色合计） */
  dailyMax: number;
  /** 通知里只写谁发来了消息，不显示内容 */
  hideBody: boolean;
}

export const BACKGROUND_NOTIFY_MAX = 10;
export const DEFAULT_BACKGROUND_NOTIFY: BackgroundNotifySettings = {
  enabled: false,
  quietStart: 23,
  quietEnd: 8,
  dailyMax: 3,
  hideBody: false,
};

const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** 完整且合法才返回；用于保存与恢复设置 */
export function parseBackgroundNotify(value: unknown): BackgroundNotifySettings | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.enabled !== 'boolean' || typeof v.hideBody !== 'boolean') return null;
  if (!intIn(v.quietStart, 0, 23) || !intIn(v.quietEnd, 0, 23) || !intIn(v.dailyMax, 1, BACKGROUND_NOTIFY_MAX)) return null;
  return {
    enabled: v.enabled,
    quietStart: v.quietStart,
    quietEnd: v.quietEnd,
    dailyMax: v.dailyMax,
    hideBody: v.hideBody,
  };
}

/** 免打扰时段，可以跨过半夜（如 23 点到次日 8 点） */
export function inQuietHours(s: Pick<BackgroundNotifySettings, 'quietStart' | 'quietEnd'>, d: Date): boolean {
  const h = d.getHours();
  return s.quietStart <= s.quietEnd
    ? h >= s.quietStart && h < s.quietEnd
    : h >= s.quietStart || h < s.quietEnd;
}

/** 现在能不能在后台发主动消息 */
export function backgroundAllowed(
  settings: BackgroundNotifySettings | undefined,
  log: OutreachLogEntry[],
  now: Date
): boolean {
  if (!settings?.enabled || inQuietHours(settings, now)) return false;
  const today = log.filter((e) => e.background && new Date(e.at).toDateString() === now.toDateString()).length;
  return today < settings.dailyMax;
}

const MAX_BODY = 120;

export function notificationText(name: string, content: string, hideBody: boolean): { title: string; body: string } {
  const text = Array.from(content.replace(/\s+/g, ' ').trim());
  if (hideBody || text.length === 0) return { title: name, body: '发来一条新消息' };
  return { title: name, body: text.length > MAX_BODY ? `${text.slice(0, MAX_BODY).join('')}…` : text.join('') };
}
