import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildCoverImageCaption,
  buildCoverSceneFromPersona,
  fallbackCoverScene,
  generateMomentsCover,
} from '@/lib/persona/moments-cover';
import { saveGeneratedMediaBuffer } from '@/lib/grok/image-generator';
import { storageRepo, DEFAULT_RUNTIME_SETTINGS } from '@/lib/storage/repository';
import { PersonaRecord } from '@/lib/storage/types';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+1N8AAAAASUVORK5CYII=';

function makePersona(slug: string, overrides: Partial<PersonaRecord> = {}): PersonaRecord {
  const now = new Date().toISOString();
  return {
    slug,
    name: '鹿汐测试',
    version: 'v2.0',
    isPreset: false,
    defaultMode: 'fun',
    intimacy: 72,
    profile: {
      mbti: 'INFP',
      personalityTags: ['文艺', '爱拍照', '安静'],
      bio: '背着胶片机四处散步的文艺少女',
      basicPersonality: '慢热但真诚',
      occupation: '自由摄影师',
    },
    emotionState: {
      primary: 'happy',
      pleasure: 0.4,
      arousal: 0.3,
      dominance: 0.2,
      intensity: 0.4,
      moodLabel: '平静',
      lastUpdated: now,
      decayRate: 0.1,
    },
    personaMd: '# 设定\n喜欢胶片和咖啡馆。',
    memoriesMd: '# 记忆\n最近常去街角咖啡馆。',
    aiProfileMd: '# 档案',
    corrections: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

async function savePersonaWithCoverSeed(slug: string, referenceImageUrl?: string) {
  const persona = makePersona(slug);
  if (referenceImageUrl) {
    persona.profile.referenceImageUrl = referenceImageUrl;
  }
  await storageRepo.savePersona(persona);
}

describe('Moments cover generation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds a persona-flavoured fallback scene and banner caption', () => {
    const persona = makePersona('cover-fallback');
    const scene = fallbackCoverScene(persona);
    expect(scene).toContain('咖啡馆');

    const caption = buildCoverImageCaption(scene);
    expect(caption).toContain('人物位于画面右侧中下部');
    expect(caption).toContain('左侧保留大面积干净留白');
    expect(caption).toContain('无水印、无文字');
  });

  it('uses offline fallback when the LLM gateway is unavailable in tests', async () => {
    const persona = makePersona('cover-offline');
    const res = await buildCoverSceneFromPersona(persona, DEFAULT_RUNTIME_SETTINGS);
    expect(res.usedModel).toBe(false);
    expect(res.scene.length).toBeGreaterThan(20);
  });

  it('generates a 1536x1024 cover, persists it, and reuses it without force', async () => {
    await savePersonaWithCoverSeed('cover-success');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('http://127.0.0.1:18630/v1/images/generations');
      const body = JSON.parse(String(init?.body));
      expect(body.size).toBe('1536x1024');
      return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG_B64 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await generateMomentsCover('cover-success');
    expect(res.generated).toBe(true);
    expect(res.coverUrl).toMatch(/^\/api\/media\/cover_.*\.png$/);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const saved = await storageRepo.getPersona('cover-success');
    expect(saved?.profile.momentsCoverUrl).toBe(res.coverUrl);
    expect(saved?.profile.momentsCoverPrompt).toContain('人物位于画面右侧中下部');

    const reused = await generateMomentsCover('cover-success');
    expect(reused.generated).toBe(false);
    expect(reused.coverUrl).toBe(res.coverUrl);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to 1024x1024 when the gateway rejects the banner size', async () => {
    await savePersonaWithCoverSeed('cover-size-fallback');
    const sizes: string[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      sizes.push(body.size);
      if (body.size !== '1024x1024') {
        return new Response('unsupported size', { status: 400 });
      }
      return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG_B64 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await generateMomentsCover('cover-size-fallback');
    expect(sizes).toEqual(['1536x1024', '1024x1024']);
    expect(res.coverUrl).toMatch(/^\/api\/media\/cover_.*\.png$/);
  });

  it('uses the persona reference image through /images/edits for character-in-frame covers', async () => {
    const refUrl = await saveGeneratedMediaBuffer(
      Buffer.from(TINY_PNG_B64, 'base64'),
      'png',
      'ref'
    );
    await savePersonaWithCoverSeed('cover-reference', refUrl);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('http://127.0.0.1:18630/v1/images/edits');
      const form = init?.body as FormData;
      expect(form.get('size')).toBe('1536x1024');
      expect(String(form.get('prompt'))).toContain('EXACT same person');
      return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG_B64 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await generateMomentsCover('cover-reference');
    expect(res.usedModel).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.coverUrl).toMatch(/^\/api\/media\/cover_.*\.png$/);
  });

  it('rejects without touching the persona when both sizes fail', async () => {
    await savePersonaWithCoverSeed('cover-failure');
    const fetchMock = vi.fn(async () => new Response('gateway down', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(generateMomentsCover('cover-failure')).rejects.toThrow(/封面图生成失败/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const saved = await storageRepo.getPersona('cover-failure');
    expect(saved?.profile.momentsCoverUrl).toBeUndefined();
  });
});
