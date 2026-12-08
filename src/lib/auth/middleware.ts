import { NextRequest, NextResponse } from 'next/server';
import { verifyToken, JWTPayload } from './jwt';

export interface AuthenticatedRequest extends NextRequest {
  user?: JWTPayload;
}

export interface OptionalAuthRequest extends Request {
  user?: JWTPayload;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RouteHandler = (req: AuthenticatedRequest, context?: any) => Promise<NextResponse>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type OptionalAuthHandler = (req: OptionalAuthRequest, context?: any) => Promise<NextResponse | Response>;

/**
 * Returns true when authentication is strictly enforced via PERSONABOT_REQUIRE_AUTH=true.
 * In default local single-user zero-config mode this is false.
 */
export function isAuthEnforced(): boolean {
  const raw = process.env.PERSONABOT_REQUIRE_AUTH?.trim().toLowerCase();
  return raw === 'true' || raw === '1';
}

export function withAuth(handler: RouteHandler) {
  return async (req: AuthenticatedRequest, context?: unknown) => {
    try {
      const authHeader = req.headers.get('authorization');

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return NextResponse.json(
          { success: false, error: { code: '1001', message: '未提供认证token' } },
          { status: 401 }
        );
      }

      const token = authHeader.split(' ')[1];
      const payload = verifyToken(token);

      req.user = payload;

      return handler(req, context);
    } catch {
      return NextResponse.json(
        { success: false, error: { code: '1002', message: 'token无效或已过期' } },
        { status: 401 }
      );
    }
  };
}

/**
 * Unified auth boundary guard:
 * - When PERSONABOT_REQUIRE_AUTH=true, requires a valid Bearer token (401 otherwise).
 * - In default local zero-config mode, allows requests without an Authorization header.
 * - Whenever an Authorization header IS provided, it MUST be a valid Bearer token (invalid -> 401).
 */
export function withOptionalAuth(handler: OptionalAuthHandler) {
  return async (req?: OptionalAuthRequest, context?: unknown) => {
    const authHeader = req?.headers?.get('authorization');

    if (authHeader) {
      if (!authHeader.startsWith('Bearer ')) {
        return NextResponse.json(
          { success: false, error: { code: '1001', message: '未提供有效的认证token' } },
          { status: 401 }
        );
      }
      const token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        return NextResponse.json(
          { success: false, error: { code: '1001', message: '未提供认证token' } },
          { status: 401 }
        );
      }
      try {
        if (req) {
          req.user = verifyToken(token);
        } else {
          verifyToken(token);
        }
      } catch {
        return NextResponse.json(
          { success: false, error: { code: '1002', message: 'token无效或已过期' } },
          { status: 401 }
        );
      }
    } else if (isAuthEnforced()) {
      return NextResponse.json(
        { success: false, error: { code: '1001', message: '未提供认证token' } },
        { status: 401 }
      );
    }

    return handler(req as OptionalAuthRequest, context);
  };
}

export interface OwnerAccessResult {
  allowed: boolean;
  status?: 401 | 403;
  code?: string;
  message?: string;
}

/**
 * Checks whether `userId` may access a resource owned by `ownerId`.
 * - Preset resources (`isPreset` or `ownerId === null`) are read-only: writes return 403.
 * - Cross-user access (`ownerId` set and `userId !== ownerId`) returns 403.
 * - When auth is enforced and `userId` is missing on a non-preset resource, returns 401.
 */
export function assertOwnerAccess(
  userId: string | undefined | null,
  ownerId: string | undefined | null,
  isPreset: boolean,
  mode: 'read' | 'write' = 'write'
): OwnerAccessResult {
  if (isPreset || ownerId === null) {
    if (mode === 'write') {
      return {
        allowed: false,
        status: 403,
        code: '1006',
        message: '预设角色为只读，不允许修改',
      };
    }
    return { allowed: true };
  }

  if (ownerId) {
    if (!userId) {
      return isAuthEnforced()
        ? { allowed: false, status: 401, code: '1001', message: '未提供认证token' }
        : { allowed: false, status: 403, code: '1004', message: '无权访问他人资源' };
    }
    if (userId !== ownerId) {
      return {
        allowed: false,
        status: 403,
        code: '1004',
        message: '无权访问他人资源',
      };
    }
    return { allowed: true };
  }

  if (isAuthEnforced() && !userId) {
    return {
      allowed: false,
      status: 401,
      code: '1001',
      message: '未提供认证token',
    };
  }

  return { allowed: true };
}

export function withAdminAuth(handler: RouteHandler) {
  return withAuth(async (req: AuthenticatedRequest, context?: unknown) => {
    if (req.user?.role !== 'admin') {
      return NextResponse.json(
        { success: false, error: { code: '1005', message: '需要管理员权限' } },
        { status: 403 }
      );
    }
    return handler(req, context);
  });
}
