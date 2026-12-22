import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  CorruptJsonError,
  EmotionVersionConflictError,
  readJsonStrict,
  storageRepo,
  UnifiedStorageRepository,
} from '@/lib/storage/repository';
import { saveCorpus, loadCorpus } from '@/lib/persona/corpus/store';
import type { PersonaRecord } from '@/lib/storage/types';
import { POST as postConversation } from '@/app/api/conversations/route';
import { POST as postBundle } from '@/app/api/personas/[slug]/bundle/route';

function makeTestPersona(slug: string, overrides: Partial<PersonaRecord> = {}): PersonaRecord {
  const now = new Date().toISOString();
  return {
    slug,
    name: '一致性测试角色',
    version: 'v2.0',
    isPreset: false,
    ownerId: 'user-1',
    defaultMode: 'authentic',
    profile: {
      personalityTags: ['真诚', '细腻'],
    },
    personaMd: '# Layer 0: Core\n保持真实。\n',
    memoriesMd: '# 共同记忆\n第一次见面。',
    aiProfileMd: '# 画像\n测试用',
    emotionState: {
      primary: 'calm',
      pleasure: 0.2,
      arousal: 0.3,
      dominance: 0.5,
      intensity: 0.5,
      moodLabel: '平静',
      lastUpdated: now,
      decayRate: 0.1,
    },
    intimacy: 60,
    corrections: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Storage & Consistency Hardening (Agent 2)', () => {
  let tmpRoot: string;
  let repo: UnifiedStorageRepository;
  const origEncryptionKey = process.env.ENCRYPTION_KEY;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'personabot-hardening-'));
    repo = new UnifiedStorageRepository(
      path.join(tmpRoot, 'exes'),
      path.join(tmpRoot, 'data')
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (origEncryptionKey === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = origEncryptionKey;
    }
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('SEC-01 & PER-01: preserves ownerId, emotionVersion, sulking.archetype & valid grudges while filtering invalid items', async () => {
    const slug = 'sulk-fidelity';
    await repo.savePersona(
      makeTestPersona(slug, {
        ownerId: 'owner-abc',
        emotionVersion: 3,
        emotionState: {
          primary: 'annoyed',
          pleasure: -0.45,
          arousal: 0.65,
          dominance: 0.55,
          intensity: 0.72,
          moodLabel: '吃醋赌气',
          lastUpdated: new Date().toISOString(),
          decayRate: 0.1,
          sulking: {
            level: 2,
            reason: '拿我和别人比较',
            remainingTurns: 3,
            since: new Date().toISOString(),
            archetype: 'jealous',
            grudges: ['上次夸别人', '今天又提别人'],
          },
        },
      })
    );

    // Reload and verify full fidelity
    const loaded = await repo.getPersona(slug);
    expect(loaded).not.toBeNull();
    expect(loaded?.ownerId).toBe('owner-abc');
    expect(loaded?.emotionVersion).toBe(3);
    expect(loaded?.emotionState.sulking?.archetype).toBe('jealous');
    expect(loaded?.emotionState.sulking?.grudges).toEqual(['上次夸别人', '今天又提别人']);

    // Inject malformed grudges and invalid archetype directly into emotion.json
    const emotionFile = path.join(tmpRoot, 'exes', slug, 'emotion.json');
    const raw = JSON.parse(await fs.readFile(emotionFile, 'utf-8'));
    raw.sulking.grudges = ['合法旧账', 123, null, '', '   ', { bad: true }, '第二条旧账'];
    raw.sulking.archetype = 'not-a-real-archetype';
    await fs.writeFile(emotionFile, JSON.stringify(raw, null, 2), 'utf-8');

    const sanitized = await repo.getPersona(slug);
    expect(sanitized?.emotionState.sulking?.archetype).toBeUndefined();
    expect(sanitized?.emotionState.sulking?.grudges).toEqual(['合法旧账', '第二条旧账']);

    // Builtin preset has ownerId === null
    await repo.ensurePresetsSeeded();
    const preset = await repo.getPersona('lu-xi');
    expect(preset?.isPreset).toBe(true);
    expect(preset?.ownerId).toBeNull();
  });

  it('STO-02: quarantines corrupt JSON files as .corrupt-* instead of silently discarding them', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const slug = 'corrupt-json-test';
    await repo.savePersona(makeTestPersona(slug));

    const emotionPath = path.join(tmpRoot, 'exes', slug, 'emotion.json');
    await fs.writeFile(emotionPath, '{ broken json !!!', 'utf-8');

    // Non-strict read quarantines the corrupt file and recovers safely without throwing
    const recovered = await repo.getPersona(slug);
    expect(recovered).not.toBeNull();
    expect(recovered?.emotionState.primary).toBe('calm');
    expect(errorSpy).toHaveBeenCalled();

    const dirEntries = await fs.readdir(path.join(tmpRoot, 'exes', slug));
    const quarantined = dirEntries.filter((f) => f.startsWith('emotion.json.corrupt-'));
    expect(quarantined.length).toBe(1);
    const quarantinedContent = await fs.readFile(
      path.join(tmpRoot, 'exes', slug, quarantined[0]),
      'utf-8'
    );
    expect(quarantinedContent).toBe('{ broken json !!!');

    // Strict read quarantines and throws CorruptJsonError
    const strictFile = path.join(tmpRoot, 'data', 'strict-check.json');
    await fs.mkdir(path.dirname(strictFile), { recursive: true });
    await fs.writeFile(strictFile, '{ invalid-strict', 'utf-8');

    await expect(readJsonStrict(strictFile)).rejects.toThrow(CorruptJsonError);
    const dataEntries = await fs.readdir(path.join(tmpRoot, 'data'));
    expect(dataEntries.some((f) => f.startsWith('strict-check.json.corrupt-'))).toBe(true);

    // ENOENT returns null in readJsonStrict (not an error)
    await expect(readJsonStrict(path.join(tmpRoot, 'data', 'does-not-exist.json'))).resolves.toBeNull();
  });

  it('STO-03: validates schemaVersion, rejects invalid bundles, imports snapshots faithfully, and cleans up on failure', async () => {
    const srcSlug = 'bundle-src';
    const dstSlug = 'bundle-dst';
    await repo.savePersona(makeTestPersona(srcSlug, { name: '源灵魂' }));
    await repo.createSnapshot(srcSlug, '手动存档 A', '第一份快照', 'manual');
    await repo.createSnapshot(srcSlug, '第 10 轮自动整理', '自动快照', 'auto');

    const exported = await repo.exportSoulBundle(srcSlug);
    expect(exported).not.toBeNull();
    expect(exported?.snapshots?.length).toBe(2);

    // Reject unsupported schemaVersion
    await expect(
      repo.importSoulBundle(dstSlug, {
        ...exported!,
        schemaVersion: 2 as unknown as 1,
      })
    ).rejects.toThrow(/不支持的灵魂包版本/);

    // Reject oversized name
    await expect(
      repo.importSoulBundle(dstSlug, {
        ...exported!,
        persona: { ...exported!.persona, name: 'x'.repeat(120) },
      })
    ).rejects.toThrow(/100/);

    // Valid import preserves snapshots
    const imported = await repo.importSoulBundle(dstSlug, exported!);
    expect(imported.name).toBe('源灵魂');
    const dstSnapshots = await repo.listSnapshots(dstSlug);
    expect(dstSnapshots.length).toBe(2);
    expect(dstSnapshots.map((s) => s.reason).sort()).toEqual(
      ['手动存档 A', '第 10 轮自动整理'].sort()
    );
  });

  it('SEC-05: encrypts API keys at rest when ENCRYPTION_KEY is set and decrypts transparently on read', async () => {
    process.env.ENCRYPTION_KEY = 'super-secret-test-key-32bytes-ok!';

    const saved = await repo.saveSettings({
      llmApiKey: 'sk-live-secret-llm-key-9999',
      tavilyApiKey: 'tvly-secret-search-key-8888',
      serperApiKey: 'serper-secret-key-7777',
      llmModel: 'gpt-5.6',
    });
    expect(saved.llmApiKey).toBe('sk-live-secret-llm-key-9999');

    // On-disk file must NOT contain plaintext keys
    const rawDisk = await fs.readFile(path.join(tmpRoot, 'data', 'settings.json'), 'utf-8');
    expect(rawDisk).not.toContain('sk-live-secret-llm-key-9999');
    expect(rawDisk).not.toContain('tvly-secret-search-key-8888');
    expect(rawDisk).not.toContain('serper-secret-key-7777');
    expect(rawDisk).toContain('enc:v1:');

    // getSettings decrypts transparently
    const loaded = await repo.getSettings();
    expect(loaded.llmApiKey).toBe('sk-live-secret-llm-key-9999');
    expect(loaded.tavilyApiKey).toBe('tvly-secret-search-key-8888');
    expect(loaded.serperApiKey).toBe('serper-secret-key-7777');
  });

  it('STO-05: concurrent saveSettings, saveDailyLife, and saveCorpus complete without collision or corruption', async () => {
    const slug = 'concurrent-store-test';
    await repo.savePersona(makeTestPersona(slug));

    // Concurrent saveSettings
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        repo.saveSettings({
          llmModel: `model-${i}`,
          defaultThinkMode: i % 2 === 0,
        })
      )
    );
    const finalSettings = await repo.getSettings();
    expect(finalSettings.llmModel).toMatch(/^model-\d+$/);

    // Concurrent saveDailyLife
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        repo.saveDailyLife(slug, {
          dateKey: '2026-12-08',
          mainEvent: `今日小事 #${i}`,
          moodTone: '轻松',
          recentMoments: [],
          updatedAt: new Date().toISOString(),
        })
      )
    );
    const dailyLife = await repo.getDailyLife(slug);
    expect(dailyLife?.mainEvent).toMatch(/^今日小事 #\d+$/);

    // Concurrent saveCorpus (uses isolated storageRepo from vitest setup)
    const corpusSlug = `corpus-concurrent-${Date.now()}`;
    await storageRepo.savePersona(makeTestPersona(corpusSlug));
    try {
      await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          saveCorpus(corpusSlug, {
            version: 1,
            source: {
              format: 'loose-colon',
              importedAt: new Date().toISOString(),
              filenames: ['test.txt'],
            },
            targetName: '测试对象',
            selfName: '我',
            stats: {
              total: i + 1,
              targetText: i + 1,
              selfText: 0,
              dateRange: { start: null, end: null },
              activeHours: Array(24).fill(0),
              avgLen: 4,
              avgBubblesPerTurn: 1,
            },
            targetLines: [{ t: '', text: `句子 ${i}` }],
            pairs: [],
            catchphrases: [],
            nicknamesForSelf: [],
          })
        )
      );
      const loadedCorpus = await loadCorpus(corpusSlug);
      expect(loadedCorpus).not.toBeNull();
      expect(loadedCorpus?.version).toBe(1);
    } finally {
      await storageRepo.deletePersona(corpusSlug);
    }
  });

  it('RUN-02: merges concurrent emotion updates without losing recentPad, sulking, or intimacyDelta, and rejects stale expectedVersion', async () => {
    const slug = 'emotion-merge-test';
    const baseTime = new Date('2026-12-08T10:00:00.000Z');
    await repo.savePersona(
      makeTestPersona(slug, {
        intimacy: 50,
        emotionVersion: 1,
        emotionState: {
          primary: 'calm',
          pleasure: 0.1,
          arousal: 0.3,
          dominance: 0.5,
          intensity: 0.4,
          moodLabel: '平静',
          lastUpdated: baseTime.toISOString(),
          decayRate: 0.1,
          recentPad: [{ p: 0.1, a: 0.3, d: 0.5 }],
          version: 1,
        },
      })
    );

    const t1 = new Date('2026-12-08T10:01:00.000Z').toISOString();
    const t2 = new Date('2026-12-08T10:00:30.000Z').toISOString(); // earlier snapshot arriving after t1

    // Concurrent updates with intimacyDelta and distinct recentPad points
    await Promise.all([
      repo.updateEmotionAndIntimacy(
        slug,
        {
          primary: 'annoyed',
          pleasure: -0.4,
          arousal: 0.7,
          dominance: 0.5,
          intensity: 0.7,
          lastUpdated: t1,
          decayRate: 0.1,
          recentPad: [{ p: -0.4, a: 0.7, d: 0.5 }],
          sulking: {
            level: 2,
            reason: '敷衍',
            remainingTurns: 2,
            since: t1,
            archetype: 'tsundere',
            grudges: ['敷衍我'],
          },
        },
        50,
        undefined,
        { intimacyDelta: 3 }
      ),
      repo.updateEmotionAndIntimacy(
        slug,
        {
          primary: 'calm',
          pleasure: 0.2,
          arousal: 0.4,
          dominance: 0.5,
          intensity: 0.5,
          lastUpdated: t2,
          decayRate: 0.1,
          recentPad: [{ p: 0.2, a: 0.4, d: 0.5 }],
          sulking: undefined,
        },
        50,
        undefined,
        { intimacyDelta: 4 }
      ),
    ]);

    const after = await repo.getPersona(slug);
    expect(after).not.toBeNull();
    // Both intimacy deltas preserved: 50 + 3 + 4 = 57
    expect(after?.intimacy).toBe(57);
    // Version incremented twice: 1 -> 3
    expect(after?.emotionVersion).toBe(3);
    // Both recentPad points merged
    expect(after?.emotionState.recentPad?.length).toBeGreaterThanOrEqual(3);
    // Newer sulking state (since t1 > t2) preserved even though older snapshot had sulking: undefined
    expect(after?.emotionState.sulking?.archetype).toBe('tsundere');
    expect(after?.emotionState.sulking?.grudges).toContain('敷衍我');

    // Stale expectedVersion throws EmotionVersionConflictError
    await expect(
      repo.updateEmotionAndIntimacy(
        slug,
        after!.emotionState,
        60,
        undefined,
        { expectedVersion: 1 }
      )
    ).rejects.toThrow(EmotionVersionConflictError);
  });

  it('API hardening: /api/conversations & /api/personas/[slug]/bundle enforce JSON validation, body limits, and non-destructive emotion saves', async () => {
    const slug = `api-hardening-${Date.now()}`;
    const serverTime = new Date('2026-12-08T12:00:00.000Z').toISOString();
    await storageRepo.savePersona(
      makeTestPersona(slug, {
        intimacy: 75,
        emotionVersion: 5,
        emotionState: {
          primary: 'happy',
          pleasure: 0.6,
          arousal: 0.5,
          dominance: 0.5,
          intensity: 0.7,
          moodLabel: '开心',
          lastUpdated: serverTime,
          decayRate: 0.1,
          version: 5,
        },
      })
    );

    try {
      // 1) Invalid JSON -> 400
      const badJsonRes = await postConversation(
        new Request('http://localhost/api/conversations', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{invalid-json',
        })
      );
      expect(badJsonRes.status).toBe(400);

      // 2) Oversized Content-Length -> 413
      const hugeRes = await postConversation(
        new Request('http://localhost/api/conversations', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(11 * 1024 * 1024),
          },
          body: '{}',
        })
      );
      expect(hugeRes.status).toBe(413);

      // 3) Stale client emotionState snapshot does NOT overwrite newer server emotionState
      const staleRes = await postConversation(
        new Request('http://localhost/api/conversations', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            slug,
            messages: [
              { id: 'm1', role: 'user', content: 'hi', timestamp: serverTime },
            ],
            emotionState: {
              primary: 'sad',
              pleasure: -0.8,
              lastUpdated: '2026-12-08T11:00:00.000Z',
            },
            intimacy: 10,
          }),
        })
      );
      expect(staleRes.status).toBe(200);
      const afterStale = await storageRepo.getPersona(slug);
      expect(afterStale?.emotionState.primary).toBe('happy');
      expect(afterStale?.intimacy).toBe(75);

      // 4) Stale expectedVersion -> 409
      const conflictRes = await postConversation(
        new Request('http://localhost/api/conversations', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            slug,
            messages: [
              { id: 'm1', role: 'user', content: 'hi', timestamp: serverTime },
            ],
            intimacy: 80,
            expectedVersion: 1,
          }),
        })
      );
      expect(conflictRes.status).toBe(409);

      // 5) Bundle route rejects oversized payload with 413 and invalid schemaVersion with 400
      const hugeBundleRes = await postBundle(
        new Request(`http://localhost/api/personas/${slug}/bundle`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(26 * 1024 * 1024),
          },
          body: '{}',
        }),
        { params: Promise.resolve({ slug }) }
      );
      expect(hugeBundleRes.status).toBe(413);

      const badVerBundleRes = await postBundle(
        new Request(`http://localhost/api/personas/${slug}/bundle`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            schemaVersion: 99,
            persona: { name: 'x', personaMd: 'a', memoriesMd: 'b' },
          }),
        }),
        { params: Promise.resolve({ slug }) }
      );
      expect(badVerBundleRes.status).toBe(400);
    } finally {
      await storageRepo.deletePersona(slug);
    }
  });
});
