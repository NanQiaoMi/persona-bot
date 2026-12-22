import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_COOKIE, decideAccess, getAccessCode } from '@/lib/auth/access-code';

/** 不含任何个人数据、输入口令前就要能加载的内容 */
const PUBLIC_PATHS = new Set([
  '/access',
  '/api/access',
  '/api/health',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/icon.svg',
  '/apple-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
]);

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || pathname.startsWith('/_next/static/');
}

/** 全站统一入口：所有页面、接口和媒体文件都先过这里，新增路由自动受保护 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();

  const decision = decideAccess({
    host: request.headers.get('host'),
    token: request.cookies.get(ACCESS_COOKIE)?.value,
    code: getAccessCode(),
  });
  if (decision === 'allow') return NextResponse.next();

  if (pathname.startsWith('/api/') || !['GET', 'HEAD'].includes(request.method)) {
    const message =
      decision === 'need-code'
        ? '请先输入访问口令'
        : '未设置访问口令，只能在本机访问';
    return NextResponse.json(
      { success: false, code: 'ACCESS_REQUIRED', error: message, message },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const url = request.nextUrl.clone();
  url.pathname = '/access';
  url.search = '';
  if (pathname !== '/') url.searchParams.set('next', `${pathname}${search}`);
  return NextResponse.redirect(url);
}
