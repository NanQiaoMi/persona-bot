import fs from 'fs/promises';
import path from 'path';
import jwt from 'jsonwebtoken';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { encryptSecret, decryptSecret, isEncryptedSecret, maskSecret } from '@/lib/auth/crypto';
import { generateToken, verifyToken } from '@/lib/auth/jwt';
import {
  assertOwnerAccess,
  isAuthEnforced,
  withOptionalAuth,
  type OptionalAuthRequest,
} from '@/lib/auth/middleware';
import {
  canReuseStoredKeyForUrl,
  validateOutboundGatewayUrl,
} from '@/lib/security/url-guard';
import { GET as getSettings, PUT as putSettings } from '@/app/api/settings/route';
import { POST as testGateway } from '@/app/api/settings/test-gateway/route';
import { GET as getMedia } from '@/app/api/media/[filename]/route';
import { GET as getHealth } from '@/app/api/health/route';
import { POST as switchPersona } from '@/app/api/personas/[slug]/switch/route';
import { GENERATED_MEDIA_DIR } from '@/lib/grok/image-generator';
import { storageRepo } from '@/lib/storage/repository';

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SEC-02: crypto.ts encrypt/decrypt roundtrip', () => {
  it('encrypts and decrypts secrets with AES-256-GCM when ENCRYPTION_KEY is configured', () => {
    process.env.ENCRYPTION_KEY = 'unit-test-strong-encryption-key-32bytes';
    const plain = 'sk-live-secret-9876543210';
    const enc = encryptSecret(plain);

    expect(isEncryptedSecret(enc)).toBe(true);
    expect(enc).not.toContain(plain);
    expect(decryptSecret(enc)).toBe(plain);
  });

  it('falls back to plaintext when ENCRYPTION_KEY is unset and masks secrets', () => {
    delete process.env.ENCRYPTION_KEY;
    const plain = 'sk-local-demo-1234';
    expect(encryptSecret(plain)).toBe(plain);
    expect(decryptSecret(plain)).toBe(plain);
    expect(maskSecret(plain)).toBe('sk-***1234');
    expect(maskSecret('short')).toBe('******');
    expect(maskSecret('')).toBe('');
  });
});

describe('SEC-02: jwt.ts fail-fast & no hardcoded default secret', () => {
  it('rejects tokens forged with the old hardcoded default secret', () => {
    delete process.env.JWT_SECRET;
    const forged = jwt.sign(
      { userId: 'attacker', username: 'evil', role: 'admin' },
      'your-default-secret-change-this',
      { expiresIn: '1h' }
    );
    expect(() => verifyToken(forged)).toThrow();
  });

  it('throws fail-fast in production when JWT_SECRET is missing or placeholder', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.JWT_SECRET;
    expect(() =>
      generateToken({ userId: 'u1', username: 'alice', role: 'user' })
    ).toThrow(/JWT_SECRET/);

    process.env.JWT_SECRET = 'your-default-secret-change-this';
    expect(() =>
      generateToken({ userId: 'u1', username: 'alice', role: 'user' })
    ).toThrow(/JWT_SECRET/);

    process.env.JWT_SECRET = 'prod-strong-random-jwt-secret-value';
    const token = generateToken({ userId: 'u1', username: 'alice', role: 'user' });
    expect(verifyToken(token)).toMatchObject({ userId: 'u1', username: 'alice', role: 'user' });
  });
});

describe('SEC-01 & SEC-03: unified auth boundary helpers', () => {
  it('withOptionalAuth allows anonymous local access by default, but rejects invalid Bearer tokens and enforces when PERSONABOT_REQUIRE_AUTH=true', async () => {
    delete process.env.PERSONABOT_REQUIRE_AUTH;
    expect(isAuthEnforced()).toBe(false);

    const handler = vi.fn(async (req: OptionalAuthRequest) =>
      new Response(JSON.stringify({ user: req.user || null }), { status: 200 })
    );
    const wrapped = withOptionalAuth(handler);

    // Anonymous local mode allowed
    const res1 = await wrapped(new Request('http://localhost/api/test') as OptionalAuthRequest);
    expect(res1.status).toBe(200);

    // Invalid Bearer token rejected with 401 even in local mode
    const res2 = await wrapped(
      new Request('http://localhost/api/test', {
        headers: { authorization: 'Bearer forged.invalid.token' },
      }) as OptionalAuthRequest
    );
    expect(res2.status).toBe(401);

    // Enforced mode rejects anonymous requests
    process.env.PERSONABOT_REQUIRE_AUTH = 'true';
    expect(isAuthEnforced()).toBe(true);
    const res3 = await wrapped(new Request('http://localhost/api/test') as OptionalAuthRequest);
    expect(res3.status).toBe(401);

    // Valid token passes in enforced mode
    const token = generateToken({ userId: 'u1', username: 'alice', role: 'user' });
    const res4 = await wrapped(
      new Request('http://localhost/api/test', {
        headers: { authorization: `Bearer ${token}` },
      }) as OptionalAuthRequest
    );
    expect(res4.status).toBe(200);
  });

  it('assertOwnerAccess blocks preset writes and cross-user access with 403', () => {
    expect(assertOwnerAccess('u1', null, true, 'write')).toMatchObject({
      allowed: false,
      status: 403,
    });
    expect(assertOwnerAccess('u1', null, true, 'read')).toMatchObject({
      allowed: true,
    });
    expect(assertOwnerAccess('u2', 'u1', false, 'read')).toMatchObject({
      allowed: false,
      status: 403,
    });
    expect(assertOwnerAccess('u1', 'u1', false, 'write')).toMatchObject({
      allowed: true,
    });
  });
});

describe('SEC-02: /api/settings key redaction, whitelist, and preservation', () => {
  it('never leaks plaintext API keys in GET or PUT and preserves stored keys on empty submit', async () => {
    delete process.env.LLM_API_KEY;
    delete process.env.TAVILY_API_KEY;
    delete process.env.SERPER_API_KEY;

    // 1. Save real keys via PUT
    const putRes = await putSettings(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llmBaseUrl: 'http://127.0.0.1:8000/v1',
          llmApiKey: 'sk-super-secret-llm-key-9999',
          tavilyApiKey: 'tvly-super-secret-tavily-8888',
          serperApiKey: 'serper-super-secret-7777',
          injectedArbitraryField: 'should-not-persist',
        }),
      })
    );
    expect(putRes.status).toBe(200);
    const putJson = await putRes.json();
    const putRaw = JSON.stringify(putJson);
    expect(putRaw).not.toContain('sk-super-secret-llm-key-9999');
    expect(putRaw).not.toContain('tvly-super-secret-tavily-8888');
    expect(putRaw).not.toContain('serper-super-secret-7777');
    expect(putJson.settings.llmApiKey).toBe('');
    expect(putJson.settings.tavilyApiKey).toBe('');
    expect(putJson.settings.serperApiKey).toBe('');
    expect(putJson.settings.hasConfiguredKey).toBe(true);
    expect(putJson.settings.hasTavilyKey).toBe(true);
    expect(putJson.settings.hasSerperKey).toBe(true);
    expect(putJson.settings.llmApiKeyMasked).toBe('sk-***9999');
    expect(putJson.settings.tavilyApiKeyMasked).toBe('tvl***8888');
    expect(putJson.settings.serperApiKeyMasked).toBe('ser***7777');
    expect(putJson.settings.injectedArbitraryField).toBeUndefined();

    // 2. GET also redacts all keys
    const getRes = await getSettings(new Request('http://localhost/api/settings'));
    expect(getRes.status).toBe(200);
    const getJson = await getRes.json();
    const getRaw = JSON.stringify(getJson);
    expect(getRaw).not.toContain('sk-super-secret-llm-key-9999');
    expect(getJson.settings.llmApiKey).toBe('');
    expect(getJson.settings.hasConfiguredKey).toBe(true);
    expect(getJson.settings.llmApiKeyMasked).toBe('sk-***9999');

    // 3. Submitting empty/masked keys preserves stored keys
    const preserveRes = await putSettings(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llmModel: 'gpt-5.6',
          llmApiKey: '',
          tavilyApiKey: 'tvl***8888',
        }),
      })
    );
    expect(preserveRes.status).toBe(200);
    const storedAfterPreserve = await storageRepo.getSettings();
    expect(storedAfterPreserve.llmApiKey).toBe('sk-super-secret-llm-key-9999');
    expect(storedAfterPreserve.tavilyApiKey).toBe('tvly-super-secret-tavily-8888');

    // 4. Rejects cloud metadata URL in PUT
    const badUrlRes = await putSettings(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          llmBaseUrl: 'http://169.254.169.254/latest/meta-data',
        }),
      })
    );
    expect(badUrlRes.status).toBe(400);

    // Cleanup keys
    await putSettings(
      new Request('http://localhost/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clearLlmApiKey: true,
          clearTavilyApiKey: true,
          clearSerperApiKey: true,
        }),
      })
    );
  });
});

describe('SEC-02: /api/settings/test-gateway SSRF & stored-key exfiltration guard', () => {
  it('blocks cloud metadata URLs and non-http(s) protocols', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const badUrls = [
      'http://169.254.169.254/latest/meta-data',
      'http://metadata.google.internal/computeMetadata/v1/',
      'file:///etc/passwd',
      'ftp://example.com/v1',
      'javascript:alert(1)',
    ];

    for (const baseUrl of badUrls) {
      expect(validateOutboundGatewayUrl(baseUrl).ok).toBe(false);
      const res = await testGateway(
        new Request('http://localhost/api/settings/test-gateway', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ baseUrl }),
        })
      );
      expect(res.status).toBe(400);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses to send stored key to a different-origin baseUrl', async () => {
    await storageRepo.saveSettings({
      llmBaseUrl: 'http://127.0.0.1:8000/v1',
      llmApiKey: 'sk-do-not-exfiltrate-1234',
    });

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    expect(
      canReuseStoredKeyForUrl('https://attacker.example.com/v1', 'http://127.0.0.1:8000/v1')
    ).toBe(false);

    const res = await testGateway(
      new Request('http://localhost/api/settings/test-gateway', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'https://attacker.example.com/v1',
          useStoredKey: true,
        }),
      })
    );
    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Same-origin is allowed
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: 'gpt-5.6' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const okRes = await testGateway(
      new Request('http://localhost/api/settings/test-gateway', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'http://127.0.0.1:8000/v1',
          useStoredKey: true,
        }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledOnce();
    const [, init] = fetchSpy.mock.calls[0];
    expect((init?.headers as Record<string, string>)?.Authorization).toBe(
      'Bearer sk-do-not-exfiltrate-1234'
    );
  });
});

describe('SEC-04: /api/media/[filename] uses private Cache-Control', () => {
  it('returns private Cache-Control without public directive', async () => {
    await fs.mkdir(GENERATED_MEDIA_DIR, { recursive: true });
    const filename = 'sec-test-private-cache.png';
    const filePath = path.join(GENERATED_MEDIA_DIR, filename);
    await fs.writeFile(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    try {
      const res = await getMedia(new Request(`http://localhost/api/media/${filename}`), {
        params: Promise.resolve({ filename }),
      });
      expect(res.status).toBe(200);
      const cacheControl = res.headers.get('cache-control') || '';
      expect(cacheControl.toLowerCase()).toContain('private');
      expect(cacheControl.toLowerCase()).not.toContain('public');
    } finally {
      await fs.unlink(filePath).catch(() => {});
    }
  });
});

describe('STO-01: /api/health honest storage mode & unified /api/personas/[slug]/switch', () => {
  it('health endpoint does not falsely report hybrid-local-mongo when MONGODB_URI is set', async () => {
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/fake-db';
    const res = await getHealth();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.storageMode).toBe('local-unified');
    expect(json.storage.mode).toBe('local-unified');
    expect(json.storage.mode).not.toBe('hybrid-local-mongo');
    expect(json.storage.mongoConfigured).toBe(true);
  });

  it('personas/[slug]/switch uses unified storageRepo without requiring MongoDB', async () => {
    const personas = await storageRepo.listPersonas();
    expect(personas.length).toBeGreaterThan(0);
    const slug = personas[0].slug;

    const res = await switchPersona(
      new Request(`http://localhost/api/personas/${encodeURIComponent(slug)}/switch`, {
        method: 'POST',
      }) as OptionalAuthRequest,
      { params: Promise.resolve({ slug }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.persona.slug).toBe(slug);

    const notFoundRes = await switchPersona(
      new Request('http://localhost/api/personas/nonexistent-slug-xyz/switch', {
        method: 'POST',
      }) as OptionalAuthRequest,
      { params: Promise.resolve({ slug: 'nonexistent-slug-xyz' }) }
    );
    expect(notFoundRes.status).toBe(404);
  });
});
