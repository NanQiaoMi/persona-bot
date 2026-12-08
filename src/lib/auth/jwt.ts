import crypto from 'crypto';
import jwt from 'jsonwebtoken';

const JWT_EXPIRES_IN = '7d';

const PLACEHOLDER_JWT_SECRETS = new Set([
  '',
  'your-default-secret-change-this',
  'your-jwt-secret-change-this',
  'your-jwt-secret-here',
  'changeme',
  'secret',
]);

declare global {
  var __personabotEphemeralJwtSecret: string | undefined;
  var __personabotJwtWarned: boolean | undefined;
}

function isPlaceholderSecret(value: string | undefined): boolean {
  if (!value) return true;
  return PLACEHOLDER_JWT_SECRETS.has(value.trim().toLowerCase());
}

/**
 * Resolves the signing secret for JWT operations:
 * - Production: fails fast if JWT_SECRET is unset or still a placeholder.
 * - Non-production: uses JWT_SECRET if valid, otherwise generates a per-process
 *   random ephemeral secret and logs a warning once.
 */
export function getJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured && !isPlaceholderSecret(configured)) {
    return configured;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'JWT_SECRET must be set to a strong non-placeholder value in production'
    );
  }

  if (!globalThis.__personabotEphemeralJwtSecret) {
    globalThis.__personabotEphemeralJwtSecret = crypto.randomBytes(32).toString('hex');
    if (!globalThis.__personabotJwtWarned) {
      globalThis.__personabotJwtWarned = true;
      console.warn(
        '[PersonaBot] JWT_SECRET is not set (or uses a placeholder). Generated an ephemeral random secret for this process; tokens will not survive restarts.'
      );
    }
  }

  return globalThis.__personabotEphemeralJwtSecret;
}

export interface JWTPayload {
  userId: string;
  username: string;
  role: 'user' | 'admin';
}

export function generateToken(payload: JWTPayload): string {
  return jwt.sign(payload, getJwtSecret(), { expiresIn: JWT_EXPIRES_IN });
}

export function verifyToken(token: string): JWTPayload {
  return jwt.verify(token, getJwtSecret()) as JWTPayload;
}

export function decodeToken(token: string): JWTPayload | null {
  try {
    return jwt.decode(token) as JWTPayload;
  } catch {
    return null;
  }
}
