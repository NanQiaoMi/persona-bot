import crypto from 'crypto';

/**
 * 访问口令：单人使用，默认只有本机能打开；从手机等其他设备访问时必须先输入口令。
 * 口令来自 PERSONABOT_ACCESS_CODE（npm run dev:lan / start:lan 会自动生成并保存）。
 */
export const ACCESS_COOKIE = 'personabot_access';
export const ACCESS_MAX_AGE_SEC = 90 * 24 * 60 * 60;

export function getAccessCode(): string | null {
  return process.env.PERSONABOT_ACCESS_CODE?.trim() || null;
}

function safeEqual(a: string, b: string): boolean {
  const digest = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

export function isCorrectAccessCode(input: string, code: string): boolean {
  return safeEqual(input.trim(), code);
}

function sign(expiresAt: number, code: string): string {
  return crypto.createHmac('sha256', code).update(`personabot-access:${expiresAt}`).digest('base64url');
}

/** 通行凭证里不含口令本身；换口令后旧凭证全部失效 */
export function createAccessToken(code: string, now = Date.now()): string {
  const expiresAt = now + ACCESS_MAX_AGE_SEC * 1000;
  return `${expiresAt}.${sign(expiresAt, code)}`;
}

export function isValidAccessToken(token: string | undefined, code: string, now = Date.now()): boolean {
  const match = /^(\d{1,16})\.([\w-]+)$/.exec(token || '');
  if (!match) return false;
  const expiresAt = Number(match[1]);
  return expiresAt > now && safeEqual(match[2], sign(expiresAt, code));
}

/** 地址栏里是不是本机地址（localhost / 127.x / ::1） */
export function isLoopbackHost(hostHeader: string | null | undefined): boolean {
  const host = (hostHeader || '').trim().toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

export type AccessDecision = 'allow' | 'need-code' | 'not-configured';

/**
 * 设了口令：任何来源都要凭证（来源地址可以伪造，不给本机开后门）。
 * 没设口令：只接受本机地址，误把服务开到局域网时也不会裸奔。
 */
export function decideAccess(params: {
  host: string | null | undefined;
  token: string | undefined;
  code: string | null;
}): AccessDecision {
  if (params.code) return isValidAccessToken(params.token, params.code) ? 'allow' : 'need-code';
  return isLoopbackHost(params.host) ? 'allow' : 'not-configured';
}

/** 只允许跳回站内路径 */
export function safeNextPath(raw: string | string[] | null | undefined): string {
  const value = typeof raw === 'string' ? raw : '';
  if (!/^\/(?![/\\])/.test(value) || /[\\\u0000-\u001f]/.test(value)) return '/';
  return /^\/access(?:[/?#]|$)/.test(value) ? '/' : value;
}

const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 60_000;
const FAILURES_KEY = '__personabotAccessFailures';

function recentFailures(now: number): number[] {
  const g = globalThis as unknown as Record<string, number[] | undefined>;
  g[FAILURES_KEY] = (g[FAILURES_KEY] || []).filter((t) => now - t < FAILURE_WINDOW_MS);
  return g[FAILURES_KEY]!;
}

/** 一分钟内输错 10 次就暂停验证。不按 IP 计数：来源 IP 可以伪造。已通过的设备不受影响 */
export function isAccessLocked(now = Date.now()): boolean {
  return recentFailures(now).length >= MAX_FAILURES;
}

export function recordAccessFailure(now = Date.now()): void {
  recentFailures(now).push(now);
}

export function resetAccessFailures(): void {
  recentFailures(Infinity);
}
