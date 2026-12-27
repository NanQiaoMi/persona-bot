/** 用量统计里前后端共用的类型与纯函数 */
export const USAGE_PURPOSES = {
  chat: '聊天回复',
  group: '群聊',
  photo: '聊天里的图片',
  search: '联网搜索',
  proactive: '主动消息',
  summary: '聊天摘要',
  memory: '记忆整理',
  photoNote: '记住照片',
  moments: '朋友圈',
  world: '世界设定与场景',
  distill: '蒸馏与补充记录',
  appearance: '形象',
  recap: '相处回顾',
  test: '连接测试',
} as const;
export type UsagePurpose = keyof typeof USAGE_PURPOSES;
export type UsageKind = 'text' | 'image' | 'search';

/** 日志里的一行。只有这些字段，不含聊天内容、地址和密钥 */
export interface UsageEntry {
  at: string;
  purpose: UsagePurpose;
  kind: UsageKind;
  model: string;
  ms: number;
  status: 'ok' | 'fail' | 'stopped';
  input?: number;
  output?: number;
  /** 模型没有返回用量，按字数估算 */
  estimated?: boolean;
  /** 自动在后台发起，不是你操作的 */
  background?: boolean;
}

/** 某天某个用途的合计 */
export interface UsageRow {
  date: string;
  purpose: UsagePurpose;
  calls: number;
  failed: number;
  images: number;
  /** 文字调用成功的次数与总耗时，用来算平均 */
  textOk: number;
  textMs: number;
  tokens: number;
  estimated: boolean;
}

export const USAGE_RETENTION_DAYS = 30;

/** 可以单独关闭、限次数的后台任务 */
export const BACKGROUND_TASKS = [
  { key: 'moments', label: '自动发朋友圈和评论', off: '关掉后 TA 不再自己发动态，对你发的也只点赞不评论' },
  { key: 'world', label: '归纳世界设定', off: '关掉后只用本机规则归纳，认得少一些' },
  { key: 'memory', label: '定期整理记忆', off: '关掉后只用本机规则整理，学得慢一些' },
  { key: 'photoNote', label: '记住你发的照片', off: '关掉后 TA 只在你刚发时看得到照片，过后不记得拍了什么' },
] as const satisfies ReadonlyArray<{ key: UsagePurpose; label: string; off: string }>;
export type BackgroundTask = (typeof BACKGROUND_TASKS)[number]['key'];

export interface BackgroundLimit {
  enabled: boolean;
  /** 每天最多几次（所有角色合计）；0 表示不限 */
  dailyMax: number;
}
export type BackgroundLimits = Record<BackgroundTask, BackgroundLimit>;

export const DAILY_MAX_CHOICES = [0, 1, 3, 5, 10, 20, 50];
export const DEFAULT_BACKGROUND_LIMITS: BackgroundLimits = {
  moments: { enabled: true, dailyMax: 0 },
  world: { enabled: true, dailyMax: 0 },
  memory: { enabled: true, dailyMax: 0 },
  photoNote: { enabled: true, dailyMax: 0 },
};

/** 合法才返回；用于保存与恢复设置。以前存下的设置里没有的任务按默认 */
export function parseBackgroundLimits(value: unknown): BackgroundLimits | null {
  if (!value || typeof value !== 'object') return null;
  const out = {} as BackgroundLimits;
  for (const { key } of BACKGROUND_TASKS) {
    const v = (value as Record<string, Partial<BackgroundLimit> | undefined>)[key] ?? DEFAULT_BACKGROUND_LIMITS[key];
    if (typeof v?.enabled !== 'boolean') return null;
    if (!Number.isInteger(v.dailyMax) || v.dailyMax! < 0 || v.dailyMax! > 1000) return null;
    out[key] = { enabled: v.enabled, dailyMax: v.dailyMax! };
  }
  return out;
}

/** 没有返回用量时粗略估算：一个汉字约 1，英文约 4 个字符 1 */
export function estimateTokens(text: string): number {
  const wide = (text.match(/[^\x00-\xff]/g) ?? []).length;
  return Math.ceil(wide + (text.length - wide) / 4);
}
