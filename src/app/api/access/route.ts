import { NextResponse } from 'next/server';
import {
  ACCESS_COOKIE,
  ACCESS_MAX_AGE_SEC,
  createAccessToken,
  getAccessCode,
  isAccessLocked,
  isCorrectAccessCode,
  recordAccessFailure,
} from '@/lib/auth/access-code';

export const dynamic = 'force-dynamic';

function fail(status: number, error: string) {
  return NextResponse.json({ success: false, error }, { status });
}

/** 校验访问口令，通过后记住这台设备 90 天 */
export async function POST(request: Request) {
  const code = getAccessCode();
  if (!code) return fail(400, '还没有设置访问口令');
  if (isAccessLocked()) return fail(429, '输错次数太多，请一分钟后再试');

  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const input = typeof body?.code === 'string' ? body.code.slice(0, 200) : '';
  if (!input.trim()) return fail(400, '请输入访问口令');
  if (!isCorrectAccessCode(input, code)) {
    recordAccessFailure();
    return fail(401, '口令不对，再看一眼电脑终端');
  }

  const res = NextResponse.json({ success: true });
  res.cookies.set(ACCESS_COOKIE, createAccessToken(code), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: ACCESS_MAX_AGE_SEC,
    // 局域网一般是 http，只有 https 访问时才能标记 secure
    secure: new URL(request.url).protocol === 'https:',
  });
  return res;
}
