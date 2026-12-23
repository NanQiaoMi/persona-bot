/**
 * 正在生成中的对话登记（进程内）：你中途切走再切回来时，前端据此显示「正在输入」并等它写完。
 * 用 globalThis 保存，开发模式下不同路由的模块副本也能共享同一份登记。
 */
export interface InflightInfo {
  key: string;
  label: string;
  startedAt: string;
  lastTouchedAt: string;
  ttlMs: number;
  token: string;
  /** 点「停止」时用来中止这一轮 */
  controller?: AbortController;
}

export interface TryBeginInflightOptions {
  ttlMs?: number;
  now?: number;
  controller?: AbortController;
}

export type TryBeginInflightResult =
  | { acquired: true; token: string; info: InflightInfo }
  | { acquired: false; existing: InflightInfo };

type Registry = Map<string, InflightInfo>;

const GLOBAL_KEY = '__personabotInflight';
export const DEFAULT_INFLIGHT_TTL_MS = 3 * 60_000;

function registry(): Registry {
  const g = globalThis as unknown as Record<string, Registry | undefined>;
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = new Map();
  return g[GLOBAL_KEY]!;
}

/** 单聊频道用 chat:<slug>，群聊用 group:<id> */
export function inflightKey(params: { slug?: string; groupId?: string }): string | null {
  if (params.groupId) return `group:${params.groupId}`;
  if (params.slug) return `chat:${params.slug}`;
  return null;
}

function createToken(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function beginInflight(key: string, label: string, options?: TryBeginInflightOptions): string {
  const now = options?.now ?? Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_INFLIGHT_TTL_MS;
  const iso = new Date(now).toISOString();
  const token = createToken();
  registry().set(key, {
    key,
    label,
    startedAt: iso,
    lastTouchedAt: iso,
    ttlMs,
    token,
  });
  return token;
}

/**
 * 互斥获取频道生成租约：若同频道已有未过期的活跃生成回合，返回 acquired: false；
 * 否则登记并返回新 token。
 */
export function tryBeginInflight(
  key: string,
  label: string,
  options?: TryBeginInflightOptions
): TryBeginInflightResult {
  const now = options?.now ?? Date.now();
  const existing = getInflight(key, now);
  if (existing) {
    return { acquired: false, existing };
  }
  const ttlMs = options?.ttlMs ?? DEFAULT_INFLIGHT_TTL_MS;
  const iso = new Date(now).toISOString();
  const token = createToken();
  const info: InflightInfo = {
    key,
    label,
    startedAt: iso,
    lastTouchedAt: iso,
    ttlMs,
    token,
    controller: options?.controller,
  };
  registry().set(key, info);
  return { acquired: true, token, info };
}

/** 续期心跳：仅当 token 匹配当前租约时刷新 lastTouchedAt，防止长回复被误判过期 */
export function touchInflight(key: string, token: string, now = Date.now()): boolean {
  const current = registry().get(key);
  if (!current || current.token !== token) return false;
  current.lastTouchedAt = new Date(now).toISOString();
  return true;
}

/** 只结束自己登记的那一次（避免较早的一轮把较新的一轮标记成结束） */
export function endInflight(key: string, token: string): void {
  const current = registry().get(key);
  if (current && current.token === token) registry().delete(key);
}

/**
 * 停止这个频道正在生成的一轮，并等它收尾，好让你马上能再发。
 * 个别环节来不及响应时，等 waitMs 后直接放开频道：被停止的一轮不会再写入任何内容。
 */
export async function stopInflight(key: string, waitMs = 1500): Promise<boolean> {
  const info = getInflight(key);
  if (!info?.controller) return false;
  info.controller.abort();
  const deadline = Date.now() + waitMs;
  while (registry().get(key)?.token === info.token && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  endInflight(key, info.token);
  return true;
}

/** 超过租约 TTL（默认 3 分钟）未续期的登记视为异常残留，不再报告为生成中 */
export function getInflight(key: string, now = Date.now()): InflightInfo | null {
  const info = registry().get(key);
  if (!info) return null;
  const refTime = new Date(info.lastTouchedAt || info.startedAt).getTime();
  const ttl = Number.isFinite(info.ttlMs) && info.ttlMs > 0 ? info.ttlMs : DEFAULT_INFLIGHT_TTL_MS;
  if (now - refTime > ttl) {
    registry().delete(key);
    return null;
  }
  return info;
}

export function isInflight(key: string, now = Date.now()): boolean {
  return Boolean(getInflight(key, now));
}

/** 此刻有没有任何聊天在生成（整体恢复数据前要先等它们写完） */
export function hasAnyInflight(now = Date.now()): boolean {
  return [...registry().keys()].some((key) => isInflight(key, now));
}
