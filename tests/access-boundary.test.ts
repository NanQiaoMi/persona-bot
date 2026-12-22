import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../next.config';
import { POST as submitCode } from '@/app/api/access/route';
import {
  ACCESS_COOKIE,
  ACCESS_MAX_AGE_SEC,
  createAccessToken,
  isLoopbackHost,
  isValidAccessToken,
  resetAccessFailures,
  safeNextPath,
} from '@/lib/auth/access-code';
import { proxy } from '@/proxy';

const CODE = '20481024';
const LAN = '192.168.1.8:3000';

function visit(pathname: string, opts: { host?: string; token?: string; method?: string } = {}) {
  const host = opts.host ?? LAN;
  const headers: Record<string, string> = { host };
  if (opts.token) headers.cookie = `${ACCESS_COOKIE}=${opts.token}`;
  return proxy(new NextRequest(`http://${host}${pathname}`, { method: opts.method, headers }));
}
const passed = (res: Response) => res.headers.get('x-middleware-next') === '1';

/** 扫描 src/app 得到全部真实路由，新增的路由会自动纳入检查 */
function collectRoutes(file: 'route.ts' | 'page.tsx'): string[] {
  const root = path.resolve(__dirname, '../src/app');
  return (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((f) => path.basename(f) === file)
    .map(
      (f) =>
        `/${path
          .dirname(f)
          .split(path.sep)
          .filter((s) => s !== '.' && !s.startsWith('('))
          .map((s) => s.replace(/^\[.*\]$/, 'x'))
          .join('/')}`
    );
}

function submit(code: unknown) {
  return submitCode(
    new Request('http://localhost/api/access', { method: 'POST', body: JSON.stringify({ code }) })
  );
}

beforeEach(() => resetAccessFailures());
afterEach(() => vi.unstubAllEnvs());

describe('设了口令', () => {
  beforeEach(() => vi.stubEnv('PERSONABOT_ACCESS_CODE', CODE));

  it('没有凭证时，除口令与健康检查外的全部接口一律 401', () => {
    const routes = collectRoutes('route.ts');
    expect(routes.length).toBeGreaterThan(40);
    const open = routes.filter((r) => visit(r, { method: 'POST' }).status !== 401);
    expect(open.sort()).toEqual(['/api/access', '/api/health']);
    expect(visit('/api/media/a.png').status).toBe(401);
    // 图片优化接口能读到站内图片，不能当静态资源放行
    expect(passed(visit('/_next/image?url=%2Fapi%2Fmedia%2Fa.png&w=64&q=75'))).toBe(false);
  });

  it('没有凭证时，全部页面都跳到口令页并记住原来要去的地址', () => {
    const open = collectRoutes('page.tsx').filter((p) => passed(visit(p)));
    expect(open).toEqual(['/access']);
    const target = new URL(visit('/chat/lu-xi?a=1').headers.get('location')!);
    expect(target.host).toBe(LAN);
    expect(target.pathname).toBe('/access');
    expect(target.searchParams.get('next')).toBe('/chat/lu-xi?a=1');
  });

  it('伪装成本机地址也绕不过去', () => {
    expect(visit('/api/personas', { host: 'localhost:3000' }).status).toBe(401);
  });

  it('有效凭证放行；换口令、过期、篡改有效期都失效', () => {
    const token = createAccessToken(CODE);
    expect(passed(visit('/api/personas', { token }))).toBe(true);
    expect(isValidAccessToken(token, 'another-code')).toBe(false);
    expect(isValidAccessToken(token, CODE, Date.now() + ACCESS_MAX_AGE_SEC * 1000 + 1)).toBe(false);
    expect(isValidAccessToken(`9${token}`, CODE)).toBe(false);
    expect(token).not.toContain(CODE);
  });

  it('口令正确时发放可用的 HttpOnly 凭证', async () => {
    const res = await submit(` ${CODE} `);
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    const token = new RegExp(`${ACCESS_COOKIE}=([^;]+)`).exec(cookie)![1];
    expect(passed(visit('/', { token: decodeURIComponent(token) }))).toBe(true);
  });

  it('连续输错 10 次后，一分钟内对的口令也先不验', async () => {
    for (let i = 0; i < 10; i += 1) expect((await submit('wrong')).status).toBe(401);
    expect((await submit(CODE)).status).toBe(429);
    vi.useFakeTimers({ now: Date.now() + 61_000 });
    expect((await submit(CODE)).status).toBe(200);
    vi.useRealTimers();
  });
});

describe('没设口令', () => {
  beforeEach(() => vi.stubEnv('PERSONABOT_ACCESS_CODE', ''));

  it('本机零配置照常用，其他地址一律拒绝', () => {
    for (const host of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000']) {
      expect(passed(visit('/api/personas', { host }))).toBe(true);
    }
    for (const host of [LAN, 'evil.example', 'localhost.evil.example', '127.0.0.1.evil.example']) {
      expect(visit('/api/personas', { host }).status).toBe(401);
    }
    expect(isLoopbackHost(null)).toBe(false);
  });
});

it('跳转地址只允许站内路径', () => {
  expect(safeNextPath('/chat/lu-xi?a=1')).toBe('/chat/lu-xi?a=1');
  for (const bad of ['//evil.example', '/\\evil.example', '/\t/evil.example', 'https://evil.example', '/access', undefined]) {
    expect(safeNextPath(bad)).toBe('/');
  }
});

it('统一入口的请求体上限高于所有接口自己的上限，大文件不会被静默截断', () => {
  const proxyMb = parseInt(String(nextConfig.experimental?.proxyClientMaxBodySize), 10);
  const root = path.resolve(__dirname, '../src/app/api');
  const limits = (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((f) => f.endsWith('route.ts'))
    .flatMap((f) => [...fs.readFileSync(path.join(root, f), 'utf8').matchAll(/= (\d+) \* 1024 \* 1024/g)])
    .map((m) => Number(m[1]));
  expect(limits.length).toBeGreaterThan(4);
  expect(proxyMb).toBeGreaterThan(Math.max(...limits));
});
