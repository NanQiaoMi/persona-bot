import { describe, it, expect, vi, afterEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { hashPassword, comparePassword, validatePassword } from '@/lib/auth/password';
import { generateToken, verifyToken, decodeToken, type JWTPayload } from '@/lib/auth/jwt';
import { withAuth, withAdminAuth, type AuthenticatedRequest } from '@/lib/auth/middleware';

const USER: JWTPayload = { userId: 'u1', username: 'alice', role: 'user' };
const ADMIN: JWTPayload = { userId: 'a1', username: 'root', role: 'admin' };

function req(authorization?: string): AuthenticatedRequest {
  const headers: Record<string, string> = authorization ? { authorization } : {};
  return new NextRequest('http://localhost/api/x', { headers }) as AuthenticatedRequest;
}

/** 伪造：把载荷换成管理员身份但沿用原签名，格式合法但验签必然失败 */
function forgeAsAdmin(token: string): string {
  const [header, , signature] = token.split('.');
  const adminPayload = generateToken(ADMIN).split('.')[1];
  return `${header}.${adminPayload}.${signature}`;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('validatePassword', () => {
  it('合法密码与 8 位、100 位边界都通过', () => {
    expect(validatePassword('Abcdefg1')).toEqual({ valid: true, errors: [] });
    expect(validatePassword('Aa1' + 'x'.repeat(97)).valid).toBe(true);
  });

  it.each([
    ['Abc1', '密码长度至少8位'],
    ['Aa1' + 'x'.repeat(98), '密码长度不能超过100位'],
    ['abcdefg1', '密码必须包含至少一个大写字母'],
    ['ABCDEFG1', '密码必须包含至少一个小写字母'],
    ['Abcdefgh', '密码必须包含至少一个数字'],
  ])('%j 只报一条对应错误', (pwd, error) => {
    expect(validatePassword(pwd)).toEqual({ valid: false, errors: [error] });
  });

  it('多个问题同时出现时全部列出', () => {
    expect(validatePassword('abc').errors).toEqual([
      '密码长度至少8位',
      '密码必须包含至少一个大写字母',
      '密码必须包含至少一个数字',
    ]);
  });
});

describe('hashPassword / comparePassword', () => {
  it('哈希不等于明文、每次加盐不同、只有正确密码能比对通过', async () => {
    const [h1, h2] = await Promise.all([hashPassword('Secret123'), hashPassword('Secret123')]);
    expect(h1).not.toBe('Secret123');
    expect(h1).not.toBe(h2);
    expect(await comparePassword('Secret123', h1)).toBe(true);
    expect(await comparePassword('Secret124', h1)).toBe(false);
  }, 30_000);
});

describe('jwt', () => {
  it('签发后能验证并取回载荷', () => {
    expect(verifyToken(generateToken(USER))).toMatchObject(USER);
  });

  it('伪造或乱码的 token 验证失败', () => {
    const token = generateToken(USER);
    expect(() => verifyToken(forgeAsAdmin(token))).toThrow(/invalid signature/);
    expect(() => verifyToken('not-a-token')).toThrow();
  });

  it('超过 7 天有效期后验证失败', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const token = generateToken(USER);
    vi.setSystemTime(new Date('2026-01-08T00:00:01Z'));
    expect(() => verifyToken(token)).toThrow(/jwt expired/);
  });

  // 疑似问题：decodeToken 不校验签名，伪造的 token 也能解出载荷；只能用于展示，不能作为可信依据
  it('decodeToken 解出载荷但不校验签名，乱码返回 null', () => {
    const token = generateToken(USER);
    expect(decodeToken(token)).toMatchObject(USER);
    expect(decodeToken(forgeAsAdmin(token))).toMatchObject(ADMIN);
    expect(decodeToken('not-a-token')).toBeNull();
  });
});

describe('withAuth / withAdminAuth', () => {
  it.each([
    ['无 authorization 头', undefined, '1001'],
    ['非 Bearer 前缀', 'Basic abc', '1001'],
    ['无效 token', 'Bearer not-a-token', '1002'],
  ])('%s → 401 且不调用 handler', async (_name, authorization, code) => {
    const handler = vi.fn();
    const res = await withAuth(handler)(req(authorization));
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe(code);
    expect(handler).not.toHaveBeenCalled();
  });

  it('有效 token → 填入 req.user 并原样返回 handler 结果', async () => {
    const response = NextResponse.json({ ok: true }, { status: 201 });
    const handler = vi.fn(async () => response);
    const request = req(`Bearer ${generateToken(USER)}`);
    const res = await withAuth(handler)(request, { params: 1 });
    expect(res).toBe(response);
    expect(handler).toHaveBeenCalledWith(request, { params: 1 });
    expect(request.user).toMatchObject(USER);
  });

  it('伪造成管理员的 token 被拒绝 → 401/1002', async () => {
    const handler = vi.fn();
    const res = await withAdminAuth(handler)(req(`Bearer ${forgeAsAdmin(generateToken(USER))}`));
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('1002');
    expect(handler).not.toHaveBeenCalled();
  });

  it('普通用户访问管理员接口 → 403/1005', async () => {
    const handler = vi.fn();
    const res = await withAdminAuth(handler)(req(`Bearer ${generateToken(USER)}`));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('1005');
    expect(handler).not.toHaveBeenCalled();
  });

  it('管理员访问管理员接口 → 调用 handler', async () => {
    const handler = vi.fn(async () => NextResponse.json({ ok: true }));
    const res = await withAdminAuth(handler)(req(`Bearer ${generateToken(ADMIN)}`));
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('管理员接口未带 token 时先返回 401', async () => {
    const res = await withAdminAuth(vi.fn())(req());
    expect(res.status).toBe(401);
  });
});
