import crypto from 'crypto';

const ENC_PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const TAG_BYTES = 16;

function deriveKey(raw: string): Buffer {
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function getEncryptionKey(): string | null {
  const raw = process.env.ENCRYPTION_KEY?.trim();
  if (!raw || raw === 'your-encryption-key-change-this' || raw === 'your-encryption-key-here') {
    return null;
  }
  return raw;
}

export function isEncryptedSecret(value: string | undefined | null): boolean {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

/**
 * Encrypts a secret using AES-256-GCM when ENCRYPTION_KEY is configured.
 * Falls back to plaintext when ENCRYPTION_KEY is unset (zero-config local mode).
 */
export function encryptSecret(plaintext: string | undefined): string {
  if (!plaintext) return '';
  if (isEncryptedSecret(plaintext)) return plaintext;
  const keyRaw = getEncryptionKey();
  if (!keyRaw) return plaintext;

  const key = deriveKey(keyRaw);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, tag, encrypted]).toString('base64');
  return `${ENC_PREFIX}${payload}`;
}

/**
 * Decrypts a secret produced by encryptSecret.
 * Backward-compatible: plaintext values without prefix are returned as-is.
 */
export function decryptSecret(stored: string | undefined): string {
  if (!stored) return '';
  if (!isEncryptedSecret(stored)) return stored;
  const keyRaw = getEncryptionKey();
  if (!keyRaw) {
    throw new Error('ENCRYPTION_KEY is required to decrypt stored secrets');
  }

  const buf = Buffer.from(stored.slice(ENC_PREFIX.length), 'base64');
  if (buf.length < IV_BYTES + TAG_BYTES) {
    throw new Error('Corrupted encrypted secret payload');
  }
  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = buf.subarray(IV_BYTES + TAG_BYTES);

  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(keyRaw), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function maskSecret(secret: string | undefined | null): string {
  if (!secret) return '';
  const trimmed = secret.trim();
  if (trimmed.length <= 6) return '******';
  return `${trimmed.slice(0, 3)}***${trimmed.slice(-4)}`;
}
