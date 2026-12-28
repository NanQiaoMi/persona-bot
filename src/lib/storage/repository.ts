import crypto from 'crypto';
import { fs, path, renameFile } from '@/lib/node-io';
import { dropForgottenLines } from '@/lib/persona/memory-items';
import { memoryKey } from '@/lib/persona/memory-lifecycle';
import { decryptSecret, encryptSecret } from '@/lib/auth/crypto';
import { listDamagedFiles, type DamagedFile } from '@/lib/storage/damaged-files';
import { messagePreviewText } from '@/lib/chat/preview';
import { EMBEDDED_IMAGE_MARK, embedUserPhoto, externalizePhotos } from '@/lib/media/user-photo';
import type { PersonaDate } from '@/lib/persona/dates';
import type { OutreachState } from '@/lib/proactive/scheduler';
import {
  appendToArchive,
  joinHistory,
  readArchive,
  listCleared,
  moveToCleared,
  purgeExpiredCleared,
  restoreCleared,
  type ClearedHistory,
  setAsideHistory,
  externalizeArchivedPhotos,
} from '@/lib/storage/history-archive';
import {
  BUILTIN_PRESET_SCENE_ASSETS,
  BUILTIN_PRESETS,
} from '@/lib/persona/presets';
import {
  ensurePersonaSpec,
  type ForgottenMemory,
  inferStyleDimension,
  newLearnedId,
  PersonaSpec,
  renderPersonaMarkdown,
  type TemperamentArchetype,
} from '@/lib/persona/spec';
import {
  ConversationMemoryState,
  GroupMemoryState,
  RecapNote,
  ConversationMessage,
  CorrectionItem,
  DailyLifeState,
  GroupChat,
  MomentPost,
  MyMoment,
  PersonaEmotionSnapshot,
  PersonaMode,
  PersonaRecord,
  PersonaSnapshot,
  PersonaSnapshotMeta,
  PersonaSoulBundle,
  PersonaSummary,
  RuntimeSettings,
  SceneAsset,
  SnapshotKind,
  SulkingState,
  WorldState,
} from './types';

export const SNAPSHOT_QUOTA: Record<SnapshotKind, number> = { auto: 10, manual: 30 };

/** 兼容旧快照：没有 kind 字段时，按原因文案推断是否为自进化自动快照 */
export function inferSnapshotKind(snap: Pick<PersonaSnapshot, 'kind' | 'reason'>): SnapshotKind {
  if (snap.kind === 'auto' || snap.kind === 'manual') return snap.kind;
  return /第\s*\d+\s*轮自动/.test(snap.reason || '') ? 'auto' : 'manual';
}

/**
 * 本地数据根目录：默认是项目根目录（exes/ 与 .data/ 都在这里）。
 * 设置 PERSONABOT_DATA_ROOT 可改到别处——测试会指向临时目录，避免改动真实角色与聊天记录。
 */
export function resolveDataRoot(): string {
  const override = process.env.PERSONABOT_DATA_ROOT?.trim();
  return override
    ? path.resolve(override)
    : process.cwd();
}

const EXES_DIR = path.join(resolveDataRoot(), 'exes');
const DATA_DIR = path.join(resolveDataRoot(), '.data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

export const DEFAULT_RUNTIME_SETTINGS: RuntimeSettings = {
  llmProvider: 'local_gateway',
  llmBaseUrl: process.env.LLM_BASE_URL || 'http://127.0.0.1:8000/v1',
  llmApiKey: '',
  llmModel: process.env.LLM_MODEL || 'gpt-5.6',
  imageModel: process.env.IMAGE_MODEL || 'gpt-image-2.6',
  enableAutoSticker: true,
  enableAutoPhoto: true,
  searchProvider: process.env.TAVILY_API_KEY
    ? 'tavily'
    : process.env.SERPER_API_KEY
      ? 'serper'
      : 'gateway',
  searchGatewayUrl: process.env.SEARCH_GATEWAY_URL || '',
  tavilyApiKey: '',
  serperApiKey: '',
  defaultThinkMode: true,
  defaultDeepSearch: true,
  theme: 'light',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeSlug(slug: string): string {
  return slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'persona';
}

function defaultEmotionSnapshot(): PersonaEmotionSnapshot {
  return {
    primary: 'calm',
    pleasure: 0.15,
    arousal: 0.35,
    dominance: 0.5,
    intensity: 0.5,
    moodLabel: '平静在线',
    lastUpdated: new Date().toISOString(),
    decayRate: 0.1,
  };
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export class CorruptJsonError extends Error {
  readonly code = 'CORRUPT_JSON';
  readonly filePath: string;
  readonly quarantinePath: string | null;

  constructor(filePath: string, quarantinePath: string | null, cause?: unknown) {
    super(
      `JSON 文件已损坏: ${path.basename(filePath)}${quarantinePath ? `（已隔离至 ${path.basename(quarantinePath)}）` : ''}`
    );
    this.name = 'CorruptJsonError';
    this.filePath = filePath;
    this.quarantinePath = quarantinePath;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

export class EmotionVersionConflictError extends Error {
  readonly code = 'EMOTION_VERSION_CONFLICT';
  readonly status = 409;
  readonly expectedVersion: number;
  readonly currentVersion: number;

  constructor(expectedVersion: number, currentVersion: number) {
    super(`情绪状态版本冲突（期望 v${expectedVersion}，当前 v${currentVersion}）`);
    this.name = 'EmotionVersionConflictError';
    this.expectedVersion = expectedVersion;
    this.currentVersion = currentVersion;
  }
}

export interface UpdateEmotionOptions {
  expectedVersion?: number;
  intimacyDelta?: number;
  preserveSulkingIfOmitted?: boolean;
}

const VALID_TEMPERAMENT_ARCHETYPES = new Set<TemperamentArchetype>([
  'snappy',
  'tsundere',
  'hurt',
  'cold',
  'avoidant',
  'jealous',
]);

const VALID_PERSONA_MODES = new Set<PersonaMode>([
  'authentic',
  'fun',
  'companion',
  'analytical',
]);

function normalizeSulkingState(rawSulk: unknown): SulkingState | undefined {
  if (
    !isRecord(rawSulk) ||
    (rawSulk.level !== 1 && rawSulk.level !== 2 && rawSulk.level !== 3) ||
    typeof rawSulk.reason !== 'string' ||
    typeof rawSulk.since !== 'string' ||
    typeof rawSulk.remainingTurns !== 'number' ||
    !Number.isFinite(rawSulk.remainingTurns) ||
    rawSulk.remainingTurns <= 0
  ) {
    return undefined;
  }

  const normalized: SulkingState = {
    level: rawSulk.level,
    reason: rawSulk.reason,
    remainingTurns: Math.floor(rawSulk.remainingTurns),
    since: rawSulk.since,
  };

  if (
    typeof rawSulk.archetype === 'string' &&
    VALID_TEMPERAMENT_ARCHETYPES.has(rawSulk.archetype as TemperamentArchetype)
  ) {
    normalized.archetype = rawSulk.archetype as TemperamentArchetype;
  }

  if (Array.isArray(rawSulk.grudges)) {
    const cleanGrudges = rawSulk.grudges
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim());
    if (cleanGrudges.length > 0) {
      normalized.grudges = cleanGrudges;
    }
  }

  return normalized;
}

type PadPoint = { p: number; a: number; d: number };

function isValidPadPoint(point: unknown): point is PadPoint {
  return (
    isRecord(point) &&
    typeof point.p === 'number' &&
    Number.isFinite(point.p) &&
    typeof point.a === 'number' &&
    Number.isFinite(point.a) &&
    typeof point.d === 'number' &&
    Number.isFinite(point.d)
  );
}

function padEquals(a: PadPoint, b: PadPoint): boolean {
  return Math.abs(a.p - b.p) < 1e-6 && Math.abs(a.a - b.a) < 1e-6 && Math.abs(a.d - b.d) < 1e-6;
}

function mergeRecentPad(
  current: PadPoint[] | undefined,
  incoming: PadPoint[] | undefined
): PadPoint[] | undefined {
  const cur = Array.isArray(current) ? current.filter(isValidPadPoint) : [];
  const inc = Array.isArray(incoming) ? incoming.filter(isValidPadPoint) : [];
  if (inc.length === 0) return cur.length > 0 ? cur.slice(-5) : undefined;
  if (cur.length === 0) return inc.slice(-5);

  const merged = [...cur];
  for (const pt of inc) {
    const alreadyPresent = merged.some((existing) => padEquals(existing, pt));
    if (!alreadyPresent) {
      merged.push(pt);
    }
  }
  return merged.slice(-5);
}

/**
 * 原子写入：先写临时文件再改名替换，读的一方永远看到完整的旧内容或新内容，
 * 不会读到「刚清空、还没写完」的半截文件（并发读写同一个角色时会发生）。
 */
async function writeFileAtomic(
  targetPath: string,
  data: string,
  encoding: BufferEncoding = 'utf-8'
): Promise<void> {
  const tmp = `${targetPath}.${process.pid}.${Date.now().toString(36)}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, data, encoding);
    await renameFile(tmp, targetPath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** 主文件里保留的最近条数；更早的在归档里，不会丢 */
const RECENT_CHAT_LIMIT = 200;
const RECENT_GROUP_LIMIT = 300;
/** 导出用：去掉「不要再记」的名单，以及旧版本里那些记忆留下的原话和统计 */
function withoutForgotten(spec: PersonaSpec | undefined, forgotten: ForgottenMemory[] = []): PersonaSpec | undefined {
  if (!spec) return spec;
  const rest = { ...spec };
  delete rest.forgotten;
  if (rest.memoryStats && forgotten.length > 0) {
    const keys = new Set(forgotten.filter((f) => !f.edited).map((f) => memoryKey(f.text)));
    rest.memoryStats = Object.fromEntries(Object.entries(rest.memoryStats).filter(([key]) => !keys.has(key)));
  }
  return rest;
}

/** 灵魂包里聊天记录的体积上限：整包要能再导入（导入接口上限 25MB） */
const BUNDLE_CHAT_MAX_BYTES = 20 * 1024 * 1024;

/**
 * 写聊天主文件；超出条数的旧消息先存进归档，成功后才从主文件移走。
 * 归档失败时主文件一条不裁，下次写入会再试。
 */
async function writeRecentMessages(
  dir: string,
  messages: ConversationMessage[],
  limit: number
): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const all = await externalizePhotos(messages);
  let keep = all;
  if (all.length > limit) {
    try {
      await appendToArchive(dir, all.slice(0, -limit));
      keep = all.slice(-limit);
    } catch (err) {
      console.error('[storage] 旧聊天归档失败，暂时全部留在主文件：', err);
    }
  }
  await writeFileAtomic(path.join(dir, 'conversations.json'), JSON.stringify(keep, null, 2), 'utf-8');
}

/** 改一条消息：先找主文件，找不到再找归档 */
async function updateMessageIn(
  dir: string,
  recent: ConversationMessage[],
  messageId: string,
  mutator: (msg: ConversationMessage) => ConversationMessage,
  limit: number
): Promise<ConversationMessage | null> {
  const idx = recent.findIndex((m) => m.id === messageId);
  if (idx !== -1) {
    recent[idx] = mutator(recent[idx]);
    await writeRecentMessages(dir, recent, limit);
    return recent[idx];
  }
  const archived = (await readArchive(dir)).find((m) => m.id === messageId);
  if (!archived) return null;
  const next = mutator(archived);
  await appendToArchive(dir, [next]);
  return next;
}

async function quarantineCorruptFile(targetPath: string): Promise<string | null> {
  const stamp = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const quarantinePath = `${targetPath}.corrupt-${stamp}`;
  try {
    await renameFile(targetPath, quarantinePath);
    return quarantinePath;
  } catch {
    try {
      await fs.copyFile(targetPath, quarantinePath);
      return quarantinePath;
    } catch {
      return null;
    }
  }
}

async function readJsonSafe<T>(
  targetPath: string,
  fallback: T,
  options?: { strict?: boolean }
): Promise<T> {
  let raw: string;
  try {
    raw = await fs.readFile(targetPath, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      return fallback;
    }
    console.error(`[storage] Failed to read JSON file ${targetPath}:`, err);
    if (options?.strict) {
      throw err;
    }
    return fallback;
  }

  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    const quarantinePath = await quarantineCorruptFile(targetPath);
    console.error(
      `[storage] Corrupt JSON detected at ${targetPath}` +
        (quarantinePath ? `; quarantined to ${quarantinePath}` : ''),
      err
    );
    if (options?.strict) {
      throw new CorruptJsonError(targetPath, quarantinePath, err);
    }
    return fallback;
  }
}

export async function readJsonStrict<T>(targetPath: string): Promise<T | null> {
  return readJsonSafe<T | null>(targetPath, null, { strict: true });
}

async function readTextSafe(targetPath: string, fallback = ''): Promise<string> {
  try {
    return await fs.readFile(targetPath, 'utf-8');
  } catch {
    return fallback;
  }
}

type StorageLockRegistry = Map<string, Promise<unknown>>;
const STORAGE_LOCKS_GLOBAL_KEY = '__personabotStorageLocks';

function sharedLocks(): StorageLockRegistry {
  const g = globalThis as unknown as Record<string, StorageLockRegistry | undefined>;
  if (!g[STORAGE_LOCKS_GLOBAL_KEY]) g[STORAGE_LOCKS_GLOBAL_KEY] = new Map();
  return g[STORAGE_LOCKS_GLOBAL_KEY]!;
}

export class UnifiedStorageRepository {
  private baseDir: string;
  private dataDir: string;
  private seeded = false;

  /**
   * 按 key 串行执行异步任务，避免同一角色/会话文件被并发「读-改-写」时互相覆盖。
   * 锁表挂载在 globalThis 并按数据目录隔离，确保开发模式下跨 API 路由副本也能互斥，同时测试临时目录互不干扰。
   * 注意：不可重入，回调内不要再对同一 key 调用 withLock。
   */
  async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const locks = sharedLocks();
    const scopedKey = `${this.baseDir}|${this.dataDir}::${key}`;
    const prev = locks.get(scopedKey) || Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    locks.set(scopedKey, tail);
    try {
      return await run;
    } finally {
      if (locks.get(scopedKey) === tail) locks.delete(scopedKey);
    }
  }

  private withLocks<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
    return keys.reduceRight<() => Promise<T>>((next, key) => () => this.withLock(key, next), fn)();
  }

  /** 独占一个角色的全部数据文件（整目录删除、替换、备份时用）。回调里不要再调用会加锁的方法 */
  withPersonaExclusive<T>(slug: string, fn: () => Promise<T>): Promise<T> {
    // dates 要排在 conv 前面：发提醒时先占 dates 再写聊天，顺序相反会互相等住
    const kinds = ['dates', 'persona', 'conv', 'moments', 'assets', 'world', 'memory-state', 'daily-life'];
    return this.withLocks(kinds.map((kind) => `${kind}:${sanitizeSlug(slug)}`), fn);
  }

  /** 独占一个群的全部数据文件 */
  withGroupExclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    return this.withLocks([`group-conv:${sanitizeSlug(id)}`, `group:${sanitizeSlug(id)}`], fn);
  }

  /**
   * 原子地读取 → 修改 → 保存角色。mutator 返回 null 表示不保存。
   */
  async updatePersona(
    slug: string,
    mutator: (current: PersonaRecord) => PersonaRecord | null | Promise<PersonaRecord | null>
  ): Promise<PersonaRecord | null> {
    const safeSlug = sanitizeSlug(slug);
    return this.withLock(`persona:${safeSlug}`, async () => {
      const current = await this.getPersona(safeSlug);
      if (!current) return null;
      const next = await mutator(current);
      if (!next) return current;
      return this.writePersonaFiles(next);
    });
  }

  constructor(baseDir = EXES_DIR, dataDir = DATA_DIR) {
    this.baseDir = baseDir;
    this.dataDir = dataDir;
  }

  private getPersonaDir(slug: string): string {
    return path.join(this.baseDir, sanitizeSlug(slug));
  }

  /**
   * 原始聊天语料包的本地路径（exes/{slug}/corpus.json）。
   * 语料只存本机：不进灵魂包导出、不进快照。
   */
  getCorpusPath(slug: string): string {
    return path.join(this.getPersonaDir(slug), 'corpus.json');
  }

  /** 读取时发现损坏、已改名留存的数据文件 */
  async listDamagedFiles(): Promise<DamagedFile[]> {
    return listDamagedFiles({ exesDir: this.baseDir, dataDir: this.dataDir }, async (kind, id) =>
      (kind === 'persona' ? await this.getPersona(id) : await this.getGroup(id))?.name
    );
  }

  private getSnapshotsDir(slug: string): string {
    return path.join(this.getPersonaDir(slug), 'snapshots');
  }

  async ensurePresetsSeeded(): Promise<void> {
    if (this.seeded) return;
    await fs.mkdir(this.baseDir, { recursive: true });

    for (const preset of BUILTIN_PRESETS) {
      const dir = this.getPersonaDir(preset.slug);
      const metaPath = path.join(dir, 'meta.json');
      if (!(await fileExists(metaPath))) {
        // 资料文件损坏被移走时，人设和记忆还在：只补回资料，不用出厂内容覆盖
        const kept = await this.readPersonaFiles(preset.slug);
        await this.savePersona(
          kept
            ? {
                ...preset,
                personaMd: kept.personaMd || preset.personaMd,
                memoriesMd: kept.memoriesMd || preset.memoriesMd,
                aiProfileMd: kept.aiProfileMd || preset.aiProfileMd,
                emotionState: kept.emotionState,
                corrections: kept.corrections,
                spec: kept.spec,
              }
            : preset
        );
      }

      const defaultAssets = BUILTIN_PRESET_SCENE_ASSETS[preset.slug];
      if (defaultAssets && defaultAssets.length > 0) {
        const assetsPath = path.join(dir, 'assets.json');
        if (!(await fileExists(assetsPath))) {
          await this.saveSceneAssets(preset.slug, defaultAssets);
        }
      }
    }

    this.seeded = true;
  }

  async listPersonas(): Promise<PersonaSummary[]> {
    await this.ensurePresetsSeeded();
    const entries = await fs.readdir(this.baseDir, { withFileTypes: true }).catch(() => []);
    const summaryBySlug = new Map<string, PersonaSummary>();

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const persona = await this.getPersona(entry.name);
      if (!persona) continue;

      const conv = await this.getConversation(entry.name);
      const lastMsg = conv[conv.length - 1];
      const nextSummary: PersonaSummary = {
        slug: persona.slug,
        name: persona.name,
        version: persona.version,
        isPreset: Boolean(persona.isPreset),
        isMaster: Boolean(persona.isMaster),
        defaultMode: persona.defaultMode,
        profile: persona.profile,
        emotionState: persona.emotionState,
        intimacy: persona.intimacy,
        lastMessage: lastMsg ? messagePreviewText(lastMsg).slice(0, 80) : undefined,
        lastActive: lastMsg?.timestamp || persona.updatedAt,
        createdAt: persona.createdAt,
        updatedAt: persona.updatedAt,
      };

      const existing = summaryBySlug.get(persona.slug);
      if (
        !existing ||
        new Date(nextSummary.lastActive).getTime() >=
          new Date(existing.lastActive).getTime()
      ) {
        summaryBySlug.set(persona.slug, nextSummary);
      }
    }

    const summaries = Array.from(summaryBySlug.values());
    summaries.sort((a, b) => {
      if (Boolean(a.isMaster) !== Boolean(b.isMaster)) return a.isMaster ? -1 : 1;
      if (a.isPreset !== b.isPreset) return a.isPreset ? -1 : 1;
      return new Date(b.lastActive).getTime() - new Date(a.lastActive).getTime();
    });

    return summaries;
  }

  async getPersona(slug: string): Promise<PersonaRecord | null> {
    await this.ensurePresetsSeeded();
    return this.readPersonaFiles(slug);
  }

  private async readPersonaFiles(slug: string): Promise<PersonaRecord | null> {
    const safeSlug = sanitizeSlug(slug);
    const dir = this.getPersonaDir(safeSlug);

    if (!(await fileExists(dir))) {
      return null;
    }

    // Compatible with both v2 meta.json and legacy v1 meta.json
    const meta = await readJsonSafe<Record<string, unknown>>(path.join(dir, 'meta.json'), {});
    const personaMd = await readTextSafe(path.join(dir, 'persona.md'));
    const memoriesMd = await readTextSafe(path.join(dir, 'memories.md'));
    const aiProfileMd = await readTextSafe(path.join(dir, 'ai_profile.md'));
    const emotionRaw = await readJsonSafe<Partial<PersonaEmotionSnapshot>>(
      path.join(dir, 'emotion.json'),
      {}
    );
    const corrections = await readJsonSafe<CorrectionItem[]>(
      path.join(dir, 'corrections.json'),
      []
    );
    const specRaw = await readJsonSafe<Partial<PersonaSpec> | null>(
      path.join(dir, 'spec.json'),
      null
    );

    if (!meta.name && !personaMd) {
      return null;
    }

    const legacyProfile = (meta.profile as Record<string, unknown>) || {};
    const legacyTags = (meta.tags as Record<string, unknown>) || {};

    const now = new Date().toISOString();
    const name = String(meta.name || safeSlug);
    const isPreset = Boolean(meta.isPreset);
    const ownerId =
      meta.ownerId === null
        ? null
        : typeof meta.ownerId === 'string'
          ? meta.ownerId
          : isPreset
            ? null
            : undefined;
    const emotionVersion =
      typeof emotionRaw.version === 'number' && Number.isFinite(emotionRaw.version)
        ? emotionRaw.version
        : typeof meta.emotionVersion === 'number' && Number.isFinite(meta.emotionVersion)
          ? meta.emotionVersion
          : 0;

    return {
      slug: safeSlug,
      name,
      version: String(meta.version || 'v2.0'),
      isPreset,
      isMaster: Boolean(meta.isMaster) || safeSlug === 'master-bot',
      ownerId,
      emotionVersion,
      defaultMode: (meta.defaultMode as PersonaMode) || 'authentic',
      profile: {
        mbti: (legacyProfile.mbti as string) || undefined,
        zodiac: (legacyProfile.zodiac as string) || undefined,
        attachment:
          (legacyProfile.attachment as string) ||
          (legacyTags.attachment as string) ||
          undefined,
        duration: (legacyProfile.duration as string) || undefined,
        howMet:
          (legacyProfile.howMet as string) ||
          (legacyProfile.how_met as string) ||
          undefined,
        breakupTime:
          (legacyProfile.breakupTime as string) ||
          (legacyProfile.time_since_breakup as string) ||
          undefined,
        occupation: (legacyProfile.occupation as string) || undefined,
        personalityTags: Array.isArray(legacyProfile.personalityTags)
          ? (legacyProfile.personalityTags as string[])
          : Array.isArray(legacyTags.personality)
            ? (legacyTags.personality as string[])
            : [],
        avatarEmoji: (legacyProfile.avatarEmoji as string) || '✨',
        accentColor: (legacyProfile.accentColor as string) || '#10B981',
        avatarShape: (legacyProfile.avatarShape as string) || undefined,
        avatarColor: (legacyProfile.avatarColor as string) || undefined,
        avatarImage: (legacyProfile.avatarImage as string) || undefined,
        appearanceAnchor: (legacyProfile.appearanceAnchor as string) || undefined,
        appearanceAnchorLocked: Boolean(legacyProfile.appearanceAnchorLocked) || undefined,
        referenceImageUrl: (legacyProfile.referenceImageUrl as string) || undefined,
        bio: (legacyProfile.bio as string) || undefined,
        basicPersonality: (legacyProfile.basicPersonality as string) || undefined,
        allowProactive: legacyProfile.allowProactive === false ? false : undefined,
        momentsCoverUrl: (legacyProfile.momentsCoverUrl as string) || undefined,
        momentsCoverPrompt: (legacyProfile.momentsCoverPrompt as string) || undefined,
        momentsCoverAt: (legacyProfile.momentsCoverAt as string) || undefined,
      },
      personaMd,
      memoriesMd,
      aiProfileMd,
      emotionState: (() => {
        const merged: PersonaEmotionSnapshot = {
          ...defaultEmotionSnapshot(),
          ...emotionRaw,
          version: emotionVersion,
        };
        const validSulk = normalizeSulkingState(emotionRaw.sulking);
        return validSulk ? { ...merged, sulking: validSulk } : { ...merged, sulking: undefined };
      })(),
      intimacy: typeof meta.intimacy === 'number' ? meta.intimacy : 60,
      corrections,
      spec: ensurePersonaSpec(personaMd, specRaw),
      evolution: isRecord(meta.evolution) &&
        typeof meta.evolution.lastEvolvedUserTurn === 'number'
        ? (meta.evolution as unknown as PersonaRecord['evolution'])
        : undefined,
      relationship: isRecord(meta.relationship) &&
        typeof meta.relationship.ledgerDate === 'string'
        ? (meta.relationship as unknown as PersonaRecord['relationship'])
        : undefined,
      createdAt: String(meta.createdAt || meta.created_at || now),
      updatedAt: String(meta.updatedAt || meta.updated_at || now),
    };
  }

  async savePersona(record: PersonaRecord): Promise<PersonaRecord> {
    const safeSlug = sanitizeSlug(record.slug || record.name);
    return this.withLock(`persona:${safeSlug}`, () => this.writePersonaFiles(record));
  }

  private async writePersonaFiles(record: PersonaRecord): Promise<PersonaRecord> {
    const safeSlug = sanitizeSlug(record.slug || record.name);
    const dir = this.getPersonaDir(safeSlug);
    await fs.mkdir(dir, { recursive: true });
    await fs.mkdir(path.join(dir, 'versions'), { recursive: true });

    const now = new Date().toISOString();
    // spec 是 6/7/纠偏小节的唯一来源：写入时从 spec 重新渲染 persona.md，保证两者一致
    const spec = ensurePersonaSpec(record.personaMd || '', record.spec);
    const isPreset = Boolean(record.isPreset);
    const ownerId = isPreset ? null : record.ownerId;
    const emotionVersion =
      typeof record.emotionVersion === 'number' && Number.isFinite(record.emotionVersion)
        ? record.emotionVersion
        : typeof record.emotionState?.version === 'number' && Number.isFinite(record.emotionState.version)
          ? record.emotionState.version
          : 0;
    const normalizedEmotion: PersonaEmotionSnapshot = {
      ...record.emotionState,
      version: emotionVersion,
      sulking: normalizeSulkingState(record.emotionState?.sulking),
    };
    const normalized: PersonaRecord = {
      ...record,
      slug: safeSlug,
      isPreset,
      ownerId,
      emotionVersion,
      emotionState: normalizedEmotion,
      spec,
      personaMd: renderPersonaMarkdown(record.personaMd || '', spec.learned),
      updatedAt: now,
      createdAt: record.createdAt || now,
    };

    const meta = {
      slug: normalized.slug,
      name: normalized.name,
      version: normalized.version,
      isPreset: normalized.isPreset,
      isMaster: Boolean(normalized.isMaster) || safeSlug === 'master-bot',
      ownerId: normalized.ownerId,
      emotionVersion: normalized.emotionVersion,
      defaultMode: normalized.defaultMode,
      intimacy: normalized.intimacy,
      profile: normalized.profile,
      evolution: normalized.evolution,
      relationship: normalized.relationship,
      createdAt: normalized.createdAt,
      updatedAt: normalized.updatedAt,
    };

    // 两阶段暂存写入：先在内存中序列化并全部写完临时文件，再按顺序原子替换（meta.json 最后落盘作为提交点）
    const batchId = `${process.pid}.${Date.now().toString(36)}.${crypto.randomUUID()}`;
    const files: Array<{ target: string; tmp: string; data: string }> = [
      { target: path.join(dir, 'persona.md'), tmp: '', data: normalized.personaMd || '' },
      { target: path.join(dir, 'memories.md'), tmp: '', data: normalized.memoriesMd || '' },
      { target: path.join(dir, 'ai_profile.md'), tmp: '', data: normalized.aiProfileMd || '' },
      {
        target: path.join(dir, 'emotion.json'),
        tmp: '',
        data: JSON.stringify(normalized.emotionState, null, 2),
      },
      {
        target: path.join(dir, 'corrections.json'),
        tmp: '',
        data: JSON.stringify(normalized.corrections || [], null, 2),
      },
      { target: path.join(dir, 'spec.json'), tmp: '', data: JSON.stringify(spec, null, 2) },
      { target: path.join(dir, 'meta.json'), tmp: '', data: JSON.stringify(meta, null, 2) },
    ].map((entry) => ({
      ...entry,
      tmp: `${entry.target}.${batchId}.tmp`,
    }));

    const writtenTmps: string[] = [];
    try {
      for (const entry of files) {
        await fs.writeFile(entry.tmp, entry.data, 'utf-8');
        writtenTmps.push(entry.tmp);
      }
      for (const entry of files) {
        await renameFile(entry.tmp, entry.target);
        const idx = writtenTmps.indexOf(entry.tmp);
        if (idx >= 0) writtenTmps.splice(idx, 1);
      }
    } catch (err) {
      await Promise.all(writtenTmps.map((tmp) => fs.rm(tmp, { force: true }).catch(() => {})));
      throw err;
    }

    return normalized;
  }

  async deletePersona(slug: string): Promise<boolean> {
    const safeSlug = sanitizeSlug(slug);
    const dir = this.getPersonaDir(safeSlug);
    if (!(await fileExists(dir))) {
      return false;
    }
    // 持有全部写入锁并重试 ENOTEMPTY：避免后台记忆/世界/场景资产异步写入撞上 rm
    await this.withPersonaExclusive(safeSlug, () =>
      fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 })
    );
    // 收回「关于我」的授权，以后同名的新角色不能自动看到
    if ((await this.getSettings()).aboutMe?.sharedWith.includes(safeSlug)) {
      await this.saveSettings(({ aboutMe }) =>
        aboutMe ? { aboutMe: { ...aboutMe, sharedWith: aboutMe.sharedWith.filter((s) => s !== safeSlug) } } : {}
      );
    }
    // 角色没了，也从所在的群里移出去（否则群标题人数、@ 列表还算着 TA）
    try {
      const groups = await this.listGroups();
      for (const g of groups) {
        if (!g.memberSlugs.includes(safeSlug)) continue;
        await this.updateGroup(g.id, { memberSlugs: g.memberSlugs.filter((s) => s !== safeSlug) });
      }
    } catch {
      // 清理群成员失败不影响删除本身
    }
    return true;
  }

  async updateEmotionAndIntimacy(
    slug: string,
    emotionState: PersonaEmotionSnapshot,
    intimacy: number,
    relationship?: PersonaRecord['relationship'],
    options?: UpdateEmotionOptions
  ): Promise<void> {
    await this.updatePersona(slug, (persona) => {
      const currentVersion = persona.emotionVersion ?? persona.emotionState.version ?? 0;
      if (options?.expectedVersion !== undefined && options.expectedVersion !== currentVersion) {
        throw new EmotionVersionConflictError(options.expectedVersion, currentVersion);
      }

      const currentEmotion = persona.emotionState;
      const mergedRecentPad = mergeRecentPad(currentEmotion.recentPad, emotionState.recentPad);

      // 合并 sulking：保留并发写入且更新的闹别扭状态，不因旧快照缺失而误清空
      let mergedSulking: SulkingState | undefined;
      const hasSulkingProp = Object.prototype.hasOwnProperty.call(emotionState, 'sulking');
      if (hasSulkingProp) {
        const normalizedIncoming = normalizeSulkingState(emotionState.sulking);
        if (normalizedIncoming) {
          if (currentEmotion.sulking?.grudges?.length) {
            const combinedGrudges = Array.from(
              new Set([
                ...currentEmotion.sulking.grudges,
                ...(normalizedIncoming.grudges || []),
              ])
            ).slice(-5);
            mergedSulking =
              combinedGrudges.length > 0
                ? { ...normalizedIncoming, grudges: combinedGrudges }
                : normalizedIncoming;
          } else {
            mergedSulking = normalizedIncoming;
          }
        } else if (options?.preserveSulkingIfOmitted) {
          mergedSulking = currentEmotion.sulking;
        } else if (currentEmotion.sulking) {
          const curSince = Date.parse(currentEmotion.sulking.since);
          const incUpdated = Date.parse(emotionState.lastUpdated || '');
          // 如果锁内最新状态的 sulking 发生时间晚于本次传入快照时间，保留并发写入的 sulking
          if (Number.isFinite(curSince) && Number.isFinite(incUpdated) && curSince > incUpdated) {
            mergedSulking = currentEmotion.sulking;
          } else {
            mergedSulking = undefined;
          }
        }
      } else {
        mergedSulking = currentEmotion.sulking;
      }

      const nextVersion = currentVersion + 1;
      const mergedEmotion: PersonaEmotionSnapshot = {
        ...currentEmotion,
        ...emotionState,
        recentPad: mergedRecentPad,
        sulking: mergedSulking,
        lastUpdated: emotionState.lastUpdated || new Date().toISOString(),
        version: nextVersion,
      };

      const nextIntimacy =
        typeof options?.intimacyDelta === 'number' && Number.isFinite(options.intimacyDelta)
          ? Math.max(0, Math.min(100, Math.round(persona.intimacy + options.intimacyDelta)))
          : typeof intimacy === 'number' && Number.isFinite(intimacy)
            ? Math.max(0, Math.min(100, Math.round(intimacy)))
            : persona.intimacy;

      let mergedRelationship = persona.relationship;
      if (relationship) {
        if (persona.relationship && persona.relationship.ledgerDate === relationship.ledgerDate) {
          const prevChatMs = Date.parse(persona.relationship.lastChatAt || '');
          const nextChatMs = Date.parse(relationship.lastChatAt || '');
          mergedRelationship = {
            ledgerDate: relationship.ledgerDate,
            gainedToday: Math.max(persona.relationship.gainedToday, relationship.gainedToday),
            lastChatAt:
              Number.isFinite(prevChatMs) && (!Number.isFinite(nextChatMs) || prevChatMs > nextChatMs)
                ? persona.relationship.lastChatAt
                : relationship.lastChatAt,
          };
        } else {
          mergedRelationship = relationship;
        }
      }

      return {
        ...persona,
        emotionVersion: nextVersion,
        emotionState: mergedEmotion,
        intimacy: nextIntimacy,
        relationship: mergedRelationship,
      };
    });
  }

  async addCorrection(slug: string, correction: Omit<CorrectionItem, 'id' | 'timestamp'>): Promise<PersonaRecord | null> {
    return this.updatePersona(slug, (persona) => this.applyCorrection(persona, correction));
  }

  private applyCorrection(
    persona: PersonaRecord,
    correction: Omit<CorrectionItem, 'id' | 'timestamp'>
  ): PersonaRecord {

    const item: CorrectionItem = {
      id: `corr_${Date.now()}`,
      timestamp: new Date().toISOString(),
      ...correction,
    };
    persona.corrections = [...persona.corrections, item].slice(-50);

    // 纠偏写成 learned 条目（locked，不会被自动淘汰），写入时渲染到 persona.md 的 Correction 节立即生效
    const spec = ensurePersonaSpec(persona.personaMd, persona.spec);
    const nowIso = item.timestamp;
    // 纠偏命中的方面里还在试用的风格规则说明没通过用户这一关，直接淘汰
    const dimension = inferStyleDimension(item.correction);
    const learnedAfterCorrection = spec.learned.map((it) =>
      it.kind === 'style' && it.status === 'trial' && dimension !== 'other' && it.dimension === dimension
        ? { ...it, status: 'retired' as const, retiredReason: '被你的纠偏否决', updatedAt: nowIso }
        : it
    );
    persona.spec = {
      ...spec,
      learned: [
        ...learnedAfterCorrection,
        {
          id: newLearnedId(),
          kind: 'correction',
          text: item.botResponse
            ? `避免「${item.botResponse.slice(0, 40)}」，应当：${item.correction}`
            : item.correction,
          source: 'user-correction',
          evidenceMsgIds: [],
          confidence: 0.9,
          status: 'locked',
          hitCount: 1,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
    };
    return persona;
  }

  async getConversation(slug: string, limit = 100): Promise<ConversationMessage[]> {
    const dir = this.getPersonaDir(slug);
    const messages = await readJsonSafe<ConversationMessage[]>(
      path.join(dir, 'conversations.json'),
      []
    );
    return externalizePhotos(limit > 0 ? messages.slice(-limit) : messages);
  }

  private async writeConversationFile(slug: string, messages: ConversationMessage[]): Promise<void> {
    await writeRecentMessages(this.getPersonaDir(slug), messages, RECENT_CHAT_LIMIT);
  }

  /** 覆盖最近的聊天；传空数组 = 清空，移进回收区 */
  async saveConversation(slug: string, messages: ConversationMessage[]): Promise<void> {
    if (messages.length === 0) {
      await this.clearConversation(slug);
      return;
    }
    return this.withLock(`conv:${sanitizeSlug(slug)}`, () => this.writeConversationFile(slug, messages));
  }

  /**
   * 清空单聊：记录移进回收区保留 7 天，返回回收编号（本来就没有消息时为 null）。
   * 旧摘要和待关心的事一起收走，避免新对话里冒出上一段的记忆；恢复时一并放回。
   */
  async clearConversation(slug: string): Promise<string | null> {
    return this.withLock(`conv:${sanitizeSlug(slug)}`, async () => {
      const recent = await this.getConversation(slug, 0);
      const { summary, pendingTopics, recaps } = await this.getMemoryState(slug);
      const id = await moveToCleared(this.getPersonaDir(slug), recent, { summary, pendingTopics, recaps });
      await this.writeConversationFile(slug, []);
      await this.updateMemoryState(slug, (state) => ({ ...state, summary: undefined, pendingTopics: [], recaps: undefined }));
      return id;
    });
  }

  /** 恢复清空过的单聊；清空之后新聊的接在后面。编号不存在时返回 false */
  async restoreConversation(slug: string, clearedId: string): Promise<boolean> {
    return this.withLock(`conv:${sanitizeSlug(slug)}`, async () => {
      const recent = await this.getConversation(slug, 0);
      const restored = await restoreCleared(this.getPersonaDir(slug), clearedId, recent);
      if (!restored) return false;
      await this.writeConversationFile(slug, restored.messages.slice(-RECENT_CHAT_LIMIT));
      if (isRecord(restored.extra)) {
        const old = restored.extra as ConversationMemoryState;
        await this.updateMemoryState(slug, (state) => ({
          ...state,
          summary: state.summary ?? old.summary,
          pendingTopics: [...(old.pendingTopics ?? []), ...(state.pendingTopics ?? [])],
          recaps: { ...old.recaps, ...state.recaps },
        }));
      }
      return true;
    });
  }

  async listClearedConversations(slug: string): Promise<ClearedHistory[]> {
    return listCleared(this.getPersonaDir(slug));
  }

  async listClearedGroupConversations(id: string): Promise<ClearedHistory[]> {
    return listCleared(this.getGroupDir(id));
  }

  /** 定时执行：清空满 7 天的聊天彻底删除，返回删掉几份 */
  async purgeExpiredClearedHistory(nowMs = Date.now()): Promise<number> {
    let purged = 0;
    for (const root of [this.baseDir, this.getGroupsDir()]) {
      const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (e.isDirectory()) purged += await purgeExpiredCleared(path.join(root, e.name), nowMs);
      }
    }
    return purged;
  }

  /**
   * 旧版把你发的照片整张写在聊天文件里：转存成文件，聊天里只留地址。
   * 照片先真正落盘再改聊天文件，中途断电下次接着做；存不了的保持原样。返回改了几个文件。
   */
  async externalizeStoredPhotos(): Promise<number> {
    let changed = 0;
    const sweep = async (root: string, lock: string) => {
      const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const dir = path.join(root, e.name);
        await this.withLock(`${lock}:${e.name}`, async () => {
          const file = path.join(dir, 'conversations.json');
          const raw = await readTextSafe(file);
          if (raw.includes(EMBEDDED_IMAGE_MARK)) {
            const messages = await readJsonSafe<ConversationMessage[]>(file, []);
            const next = Array.isArray(messages) ? await externalizePhotos(messages) : messages;
            if (next !== messages) {
              await writeFileAtomic(file, JSON.stringify(next, null, 2), 'utf-8');
              changed += 1;
            }
          }
          changed += await externalizeArchivedPhotos(dir);
        });
      }
    };
    await sweep(this.baseDir, 'conv');
    await sweep(this.getGroupsDir(), 'group-conv');
    return changed;
  }

  /** 完整聊天记录（归档 + 最近），按先后顺序 */
  async getFullConversation(slug: string): Promise<ConversationMessage[]> {
    return this.withLock(`conv:${sanitizeSlug(slug)}`, async () =>
      joinHistory(await externalizePhotos(await readArchive(this.getPersonaDir(slug))), await this.getConversation(slug, 0))
    );
  }

  /**
   * 存下相处回顾里的一句话。写的时候那些聊天已经清空（哪怕又重新聊了）就不存，返回 false。
   * 和清空用同一把锁、同样的先后，检查与写入之间不会插进一次清空。
   */
  async saveRecapNote(slug: string, month: string, note: RecapNote, basedOn: string[]): Promise<boolean> {
    return this.withLock(`conv:${sanitizeSlug(slug)}`, async () => {
      const ids = new Set(basedOn);
      const now = joinHistory(await readArchive(this.getPersonaDir(slug)), await this.getConversation(slug, 0));
      if (!now.some((m) => ids.has(m.id))) return false;
      await this.updateMemoryState(slug, (state) => ({ ...state, recaps: { ...state.recaps, [month]: note } }));
      return true;
    });
  }

  /** 按 id 找一条消息，已经归档的也能找到 */
  async findConversationMessage(slug: string, messageId: string): Promise<ConversationMessage | undefined> {
    return (
      (await this.getConversation(slug, 0)).find((m) => m.id === messageId) ??
      (await this.getFullConversation(slug)).find((m) => m.id === messageId)
    );
  }

  async appendMessages(slug: string, newMessages: ConversationMessage[]): Promise<ConversationMessage[]> {
    return this.withLock(`conv:${sanitizeSlug(slug)}`, async () => {
      const existing = await this.getConversation(slug, 0);
      const merged = [...existing, ...newMessages];
      await this.writeConversationFile(slug, merged);
      return merged.slice(-RECENT_CHAT_LIMIT);
    });
  }

  /**
   * 重新生成：在同一把锁里删掉旧回复并写入新的，不会出现「旧的没了、新的还没来」的中间状态。
   * 只删助手消息，你说过的话无论如何都不会被删。
   */
  async replaceReplies(
    slug: string,
    oldReplyIds: string[],
    newMessages: ConversationMessage[]
  ): Promise<ConversationMessage[]> {
    const old = new Set(oldReplyIds);
    return this.withLock(`conv:${sanitizeSlug(slug)}`, async () => {
      const existing = await this.getConversation(slug, 0);
      const kept = existing.filter((m) => m.role !== 'assistant' || !old.has(m.id));
      const merged = [...kept, ...newMessages];
      await this.writeConversationFile(slug, merged);
      return merged.slice(-RECENT_CHAT_LIMIT);
    });
  }

  /** 改了重发：在同一把锁里把你原来那句和它的旧回复换成新的一轮 */
  async replaceTurn(
    slug: string,
    old: { userId: string; replyIds: string[] },
    newMessages: ConversationMessage[]
  ): Promise<void> {
    const replies = new Set(old.replyIds);
    await this.withLock(`conv:${sanitizeSlug(slug)}`, async () => {
      const existing = await this.getConversation(slug, 0);
      const kept = existing.filter((m) => (m.role === 'user' ? m.id !== old.userId : !replies.has(m.id)));
      await this.writeConversationFile(slug, [...kept, ...newMessages]);
    });
  }

  /** 在锁内修改单聊里的一条消息（生图回写等），不会和逐段存档互相覆盖 */
  async updateConversationMessage(
    slug: string,
    messageId: string,
    mutator: (msg: ConversationMessage) => ConversationMessage
  ): Promise<ConversationMessage | null> {
    return this.withLock(`conv:${sanitizeSlug(slug)}`, async () => {
      const recent = await this.getConversation(slug, 0);
      return updateMessageIn(this.getPersonaDir(slug), recent, messageId, mutator, RECENT_CHAT_LIMIT);
    });
  }

  private async readSnapshotFiles(slug: string): Promise<PersonaSnapshot[]> {
    const snapDir = this.getSnapshotsDir(slug);
    const entries = await fs.readdir(snapDir).catch(() => []);
    const snapshots: PersonaSnapshot[] = [];

    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const parsed = await readJsonSafe<PersonaSnapshot | null>(
        path.join(snapDir, entry),
        null
      );
      if (parsed && parsed.id && parsed.createdAt) {
        snapshots.push(parsed);
      }
    }

    snapshots.sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    return snapshots;
  }

  async createSnapshot(
    slug: string,
    reason: string,
    summary?: string,
    kind: SnapshotKind = 'manual'
  ): Promise<PersonaSnapshot | null> {
    const persona = await this.getPersona(slug);
    if (!persona) return null;
    return this.writeSnapshotFrom(persona, reason, summary, kind);
  }

  /**
   * 基于给定的角色记录写入快照（可在 updatePersona 回调内使用，不会重复加锁），并按 kind 分别执行配额淘汰
   */
  async writeSnapshotFrom(
    persona: PersonaRecord,
    reason: string,
    summary?: string,
    kind: SnapshotKind = 'manual'
  ): Promise<PersonaSnapshot> {
    const slug = persona.slug;
    const snapDir = this.getSnapshotsDir(slug);
    await fs.mkdir(snapDir, { recursive: true });

    const id = `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const snapshot: PersonaSnapshot = {
      id,
      createdAt: new Date().toISOString(),
      kind,
      reason: reason.trim() || '自动存档',
      summary: summary?.trim() || undefined,
      personaMd: persona.personaMd,
      memoriesMd: persona.memoriesMd,
      aiProfileMd: persona.aiProfileMd,
      profile: persona.profile,
      corrections: persona.corrections || [],
      intimacy: persona.intimacy,
      emotionState: persona.emotionState,
      spec: persona.spec,
    };

    await writeFileAtomic(
      path.join(snapDir, `${id}.json`),
      JSON.stringify(snapshot, null, 2),
      'utf-8'
    );

    const sameKind = (await this.readSnapshotFiles(slug)).filter(
      (snap) => inferSnapshotKind(snap) === kind
    );
    const quota = SNAPSHOT_QUOTA[kind];
    if (sameKind.length > quota) {
      await Promise.all(
        sameKind.slice(quota).map((old) =>
          fs.unlink(path.join(snapDir, `${old.id}.json`)).catch(() => {})
        )
      );
    }

    return snapshot;
  }

  async listSnapshots(slug: string): Promise<PersonaSnapshotMeta[]> {
    const all = await this.readSnapshotFiles(slug);
    return all.map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      kind: inferSnapshotKind(s),
      reason: s.reason,
      summary: s.summary,
      intimacy: s.intimacy,
      memoriesLength: (s.memoriesMd || '').length,
      personaLength: (s.personaMd || '').length,
      correctionsCount: (s.corrections || []).length,
    }));
  }

  async rollbackSnapshot(
    slug: string,
    snapshotId: string
  ): Promise<PersonaRecord | null> {
    if (!/^[a-zA-Z0-9_-]+$/.test(snapshotId)) {
      throw new Error('Invalid snapshotId');
    }

    const snapPath = path.join(this.getSnapshotsDir(sanitizeSlug(slug)), `${snapshotId}.json`);
    const snap = await readJsonSafe<PersonaSnapshot | null>(snapPath, null);
    if (!snap) return null;

    return this.updatePersona(slug, async (persona) => {
      await this.writeSnapshotFrom(
        persona,
        '回滚前自动备份',
        `回滚至 ${new Date(snap.createdAt).toLocaleString('zh-CN')} (${snap.reason})`,
        'manual'
      );

      const memoriesMd = dropForgottenLines(snap.memoriesMd, persona.spec?.forgotten);
      const restored = new Set(memoriesMd.split('\n').map(memoryKey));
      const forgotten = persona.spec?.forgotten?.filter((f) => !restored.has(memoryKey(f.text)));

      return {
        ...persona,
        personaMd: snap.personaMd,
        // 你删掉的记忆不跟着旧版本回来；改过的恢复成旧说法
        memoriesMd,
        aiProfileMd: snap.aiProfileMd ?? persona.aiProfileMd,
        profile: snap.profile || persona.profile,
        corrections: Array.isArray(snap.corrections)
          ? snap.corrections
          : persona.corrections,
        intimacy:
          typeof snap.intimacy === 'number' ? snap.intimacy : persona.intimacy,
        emotionState: snap.emotionState || persona.emotionState,
        // 旧快照没有 spec 时由 ensurePersonaSpec 从快照的 persona.md 推导
        spec: { ...ensurePersonaSpec(snap.personaMd, snap.spec), forgotten },
        updatedAt: new Date().toISOString(),
      };
    });
  }

  async exportSoulBundle(slug: string): Promise<PersonaSoulBundle | null> {
    const persona = await this.getPersona(slug);
    if (!persona) return null;

    const [full, snapshots] = await Promise.all([
      this.getFullConversation(slug),
      this.readSnapshotFiles(slug),
    ]);
    // 从最新的往前装，装到体积上限为止；装不下的条数写进包里，不悄悄少
    let start = full.length;
    let bytes = 0;
    while (start > 0) {
      bytes += Buffer.byteLength(JSON.stringify(full[start - 1], null, 6)) + 16;
      if (bytes > BUNDLE_CHAT_MAX_BYTES) break;
      start -= 1;
    }
    // 照片是单独的文件，装回消息里才能带到别的电脑；同样从最新的往前装，剩余体积装不下的只留地址
    const conversations = full.slice(start);
    for (let i = conversations.length - 1; i >= 0; i -= 1) {
      const embedded = await embedUserPhoto(conversations[i].imageUrl);
      if (!embedded) continue;
      if (bytes + embedded.length > BUNDLE_CHAT_MAX_BYTES) break;
      bytes += embedded.length;
      conversations[i] = { ...conversations[i], imageUrl: embedded };
    }

    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      // 你删掉的记忆不带出去：名单本身和旧版本里的都去掉
      persona: { ...persona, spec: withoutForgotten(persona.spec) },
      conversations,
      ...(start > 0 ? { omittedOlderMessages: start } : {}),
      snapshots: snapshots.slice(0, 10).map((snap) => ({
        ...snap,
        memoriesMd: dropForgottenLines(snap.memoriesMd, persona.spec?.forgotten),
        spec: withoutForgotten(snap.spec, persona.spec?.forgotten),
      })),
    };
  }

  async importSoulBundle(
    targetSlug: string,
    bundle: Partial<PersonaSoulBundle>
  ): Promise<PersonaRecord> {
    if (!isRecord(bundle)) {
      throw new Error('无效的灵魂包格式：根节点必须是 JSON 对象');
    }

    if (bundle.schemaVersion !== undefined && bundle.schemaVersion !== 1) {
      throw new Error(
        `不支持的灵魂包版本：${String(bundle.schemaVersion)}（当前仅支持 schemaVersion: 1）`
      );
    }

    const incoming = bundle.persona;
    if (
      !isRecord(incoming) ||
      typeof incoming.name !== 'string' ||
      typeof incoming.personaMd !== 'string' ||
      typeof incoming.memoriesMd !== 'string'
    ) {
      throw new Error('无效的灵魂包格式：缺少必要的人格字段');
    }

    const trimmedName = incoming.name.trim();
    if (!trimmedName || trimmedName.length > 100) {
      throw new Error('无效的灵魂包格式：角色名称为空或超过 100 字符上限');
    }
    if (incoming.personaMd.length > 500_000) {
      throw new Error('无效的灵魂包格式：personaMd 超过 500KB 上限');
    }
    if (incoming.memoriesMd.length > 500_000) {
      throw new Error('无效的灵魂包格式：memoriesMd 超过 500KB 上限');
    }
    if (incoming.aiProfileMd !== undefined) {
      if (typeof incoming.aiProfileMd !== 'string' || incoming.aiProfileMd.length > 200_000) {
        throw new Error('无效的灵魂包格式：aiProfileMd 类型非法或超过 200KB 上限');
      }
    }
    if (
      incoming.defaultMode !== undefined &&
      !VALID_PERSONA_MODES.has(incoming.defaultMode as PersonaMode)
    ) {
      throw new Error(`无效的灵魂包格式：不支持的默认模式 ${String(incoming.defaultMode)}`);
    }
    if (
      incoming.intimacy !== undefined &&
      (typeof incoming.intimacy !== 'number' || !Number.isFinite(incoming.intimacy))
    ) {
      throw new Error('无效的灵魂包格式：intimacy 必须是合法数字');
    }
    if (incoming.profile !== undefined && !isRecord(incoming.profile)) {
      throw new Error('无效的灵魂包格式：profile 必须是对象');
    }
    if (incoming.corrections !== undefined && !Array.isArray(incoming.corrections)) {
      throw new Error('无效的灵魂包格式：corrections 必须是数组');
    }
    if (bundle.conversations !== undefined && !Array.isArray(bundle.conversations)) {
      throw new Error('无效的灵魂包格式：conversations 必须是数组');
    }
    if (bundle.snapshots !== undefined && !Array.isArray(bundle.snapshots)) {
      throw new Error('无效的灵魂包格式：snapshots 必须是数组');
    }

    const safeTarget = sanitizeSlug(targetSlug);
    const existing = await this.getPersona(safeTarget);
    const existedBefore = Boolean(existing);

    if (existing) {
      await this.createSnapshot(
        safeTarget,
        '导入灵魂包前自动备份',
        `导入来源：${trimmedName}`
      );
    }

    const incomingProfile = isRecord(incoming.profile)
      ? (incoming.profile as unknown as PersonaRecord['profile'])
      : undefined;
    const incomingEmotion = isRecord(incoming.emotionState)
      ? ({
          ...defaultEmotionSnapshot(),
          ...(incoming.emotionState as unknown as Partial<PersonaEmotionSnapshot>),
          sulking: normalizeSulkingState(
            (incoming.emotionState as Record<string, unknown>).sulking
          ),
        } as PersonaEmotionSnapshot)
      : existing?.emotionState || defaultEmotionSnapshot();

    try {
      const saved = await this.savePersona({
        slug: safeTarget,
        name: trimmedName || existing?.name || safeTarget,
        version:
          typeof incoming.version === 'string' && incoming.version.trim()
            ? incoming.version.slice(0, 32)
            : existing?.version || '2.0',
        isPreset: existing?.isPreset ?? Boolean(incoming.isPreset),
        isMaster: existing?.isMaster ?? (Boolean(incoming.isMaster) || safeTarget === 'master-bot'),
        ownerId: existing?.ownerId ?? (typeof incoming.ownerId === 'string' ? incoming.ownerId : undefined),
        defaultMode: (incoming.defaultMode || existing?.defaultMode || 'authentic') as PersonaMode,
        profile: {
          ...(existing?.profile || {}),
          ...(incomingProfile || {}),
          personalityTags: Array.isArray(incomingProfile?.personalityTags)
            ? incomingProfile.personalityTags
                .filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
                .slice(0, 30)
            : existing?.profile?.personalityTags || [],
        },
        personaMd: incoming.personaMd,
        memoriesMd: incoming.memoriesMd,
        aiProfileMd:
          typeof incoming.aiProfileMd === 'string'
            ? incoming.aiProfileMd
            : existing?.aiProfileMd || '',
        emotionState: incomingEmotion,
        intimacy:
          typeof incoming.intimacy === 'number'
            ? Math.max(0, Math.min(100, Math.round(incoming.intimacy)))
            : existing?.intimacy ?? 65,
        corrections: Array.isArray(incoming.corrections)
          ? (incoming.corrections as CorrectionItem[]).slice(-50)
          : existing?.corrections || [],
        spec: isRecord(incoming.spec)
          ? { ...(incoming.spec as unknown as PersonaSpec), forgotten: existing?.spec?.forgotten }
          : undefined,
        createdAt:
          existing?.createdAt ||
          (typeof incoming.createdAt === 'string' ? incoming.createdAt : new Date().toISOString()),
        updatedAt: new Date().toISOString(),
      });

      if (Array.isArray(bundle.conversations)) {
        const imported = bundle.conversations;
        await this.withLock(`conv:${safeTarget}`, async () => {
          await setAsideHistory(this.getPersonaDir(safeTarget), await this.getConversation(safeTarget, 0));
          await this.writeConversationFile(safeTarget, imported);
        });
      }

      if (Array.isArray(bundle.snapshots) && bundle.snapshots.length > 0) {
        const snapDir = this.getSnapshotsDir(safeTarget);
        await fs.mkdir(snapDir, { recursive: true });
        const snapshotsToImport = bundle.snapshots.slice(0, 30);
        for (const rawSnap of snapshotsToImport) {
          if (
            !isRecord(rawSnap) ||
            typeof rawSnap.id !== 'string' ||
            typeof rawSnap.createdAt !== 'string' ||
            typeof rawSnap.personaMd !== 'string' ||
            typeof rawSnap.memoriesMd !== 'string'
          ) {
            continue;
          }
          const safeSnapId = /^[a-zA-Z0-9_-]{1,80}$/.test(rawSnap.id)
            ? rawSnap.id
            : `snap_imp_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
          const snapEmotion = isRecord(rawSnap.emotionState)
            ? ({
                ...defaultEmotionSnapshot(),
                ...(rawSnap.emotionState as unknown as Partial<PersonaEmotionSnapshot>),
                sulking: normalizeSulkingState(
                  (rawSnap.emotionState as Record<string, unknown>).sulking
                ),
              } as PersonaEmotionSnapshot)
            : saved.emotionState;
          const normalizedSnap: PersonaSnapshot = {
            id: safeSnapId,
            createdAt: rawSnap.createdAt,
            kind: rawSnap.kind === 'auto' || rawSnap.kind === 'manual' ? rawSnap.kind : inferSnapshotKind({
              kind: undefined,
              reason: typeof rawSnap.reason === 'string' ? rawSnap.reason : '',
            }),
            reason: typeof rawSnap.reason === 'string' && rawSnap.reason.trim() ? rawSnap.reason.trim() : '导入快照',
            summary: typeof rawSnap.summary === 'string' ? rawSnap.summary : undefined,
            personaMd: rawSnap.personaMd,
            memoriesMd: rawSnap.memoriesMd,
            aiProfileMd: typeof rawSnap.aiProfileMd === 'string' ? rawSnap.aiProfileMd : '',
            profile: isRecord(rawSnap.profile)
              ? (rawSnap.profile as unknown as PersonaRecord['profile'])
              : saved.profile,
            corrections: Array.isArray(rawSnap.corrections)
              ? (rawSnap.corrections as CorrectionItem[]).slice(-50)
              : [],
            intimacy:
              typeof rawSnap.intimacy === 'number' && Number.isFinite(rawSnap.intimacy)
                ? Math.max(0, Math.min(100, Math.round(rawSnap.intimacy)))
                : saved.intimacy,
            emotionState: snapEmotion,
            spec: isRecord(rawSnap.spec) ? (rawSnap.spec as unknown as PersonaSpec) : undefined,
          };
          await writeFileAtomic(
            path.join(snapDir, `${safeSnapId}.json`),
            JSON.stringify(normalizedSnap, null, 2),
            'utf-8'
          );
        }
      }

      return saved;
    } catch (err) {
      if (!existedBefore) {
        await fs.rm(this.getPersonaDir(safeTarget), { recursive: true, force: true }).catch(() => {});
      }
      throw err;
    }
  }

  async getSettings(): Promise<RuntimeSettings> {
    await fs.mkdir(this.dataDir, { recursive: true });
    const filePath = path.join(this.dataDir, 'settings.json');
    const saved = await readJsonSafe<Partial<RuntimeSettings>>(filePath, {});
    const merged: RuntimeSettings = {
      ...DEFAULT_RUNTIME_SETTINGS,
      ...saved,
    };
    return {
      ...merged,
      llmApiKey: decryptSecret(merged.llmApiKey),
      tavilyApiKey: decryptSecret(merged.tavilyApiKey),
      serperApiKey: decryptSecret(merged.serperApiKey),
    };
  }

  async saveSettings(
    change: Partial<RuntimeSettings> | ((current: RuntimeSettings) => Partial<RuntimeSettings>)
  ): Promise<RuntimeSettings> {
    return this.withLock('settings', async () => {
      const current = await this.getSettings();
      const updated: RuntimeSettings = {
        ...current,
        ...(typeof change === 'function' ? change(current) : change),
      };
      const toPersist: RuntimeSettings = {
        ...updated,
        llmApiKey: encryptSecret(updated.llmApiKey),
        tavilyApiKey: encryptSecret(updated.tavilyApiKey),
        serperApiKey: encryptSecret(updated.serperApiKey),
      };
      await fs.mkdir(this.dataDir, { recursive: true });
      const targetPath = path.join(this.dataDir, 'settings.json');
      await writeFileAtomic(targetPath, JSON.stringify(toPersist, null, 2), 'utf-8');
      await fs.chmod(targetPath, 0o600).catch(() => {});
      return updated;
    });
  }

  /** 所有 Bot 主动消息的发送记录与上次在线时间（.data/proactive-outreach.json） */
  async getOutreachState(): Promise<OutreachState> {
    const parsed = await readJsonSafe<Partial<OutreachState>>(path.join(this.dataDir, 'proactive-outreach.json'), {});
    return { log: Array.isArray(parsed.log) ? parsed.log : [], lastSeenAt: parsed.lastSeenAt };
  }

  async updateOutreachState(fn: (current: OutreachState) => OutreachState): Promise<OutreachState> {
    return this.withLock('outreach', async () => {
      const next = fn(await this.getOutreachState());
      await fs.mkdir(this.dataDir, { recursive: true });
      await writeFileAtomic(path.join(this.dataDir, 'proactive-outreach.json'), JSON.stringify(next, null, 2), 'utf-8');
      return next;
    });
  }

  async getDailyLife(slug: string): Promise<DailyLifeState | null> {
    const safeSlug = sanitizeSlug(slug);
    const filePath = path.join(this.getPersonaDir(safeSlug), 'daily-life.json');
    const parsed = await readJsonSafe<Partial<DailyLifeState> | null>(filePath, null);
    if (!parsed || typeof parsed.dateKey !== 'string' || typeof parsed.mainEvent !== 'string') {
      return null;
    }
    return {
      dateKey: parsed.dateKey,
      mainEvent: parsed.mainEvent,
      moodTone: typeof parsed.moodTone === 'string' ? parsed.moodTone : '平静',
      recentMoments: Array.isArray(parsed.recentMoments) ? parsed.recentMoments.slice(0, 3) : [],
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  }

  async saveDailyLife(slug: string, state: DailyLifeState): Promise<DailyLifeState> {
    const safeSlug = sanitizeSlug(slug);
    return this.withLock(`daily-life:${safeSlug}`, async () => {
      const dir = this.getPersonaDir(safeSlug);
      await fs.mkdir(dir, { recursive: true });
      const normalized: DailyLifeState = {
        ...state,
        recentMoments: (state.recentMoments || []).slice(0, 3),
      };
      await writeFileAtomic(
        path.join(dir, 'daily-life.json'),
        JSON.stringify(normalized, null, 2),
        'utf-8'
      );
      return normalized;
    });
  }

  async getMoments(slug: string): Promise<MomentPost[]> {
    const safeSlug = sanitizeSlug(slug);
    const filePath = path.join(this.getPersonaDir(safeSlug), 'moments.json');
    const parsed = await readJsonSafe<MomentPost[]>(filePath, []);
    return Array.isArray(parsed) ? parsed : [];
  }

  async saveMoments(slug: string, posts: MomentPost[]): Promise<MomentPost[]> {
    const safeSlug = sanitizeSlug(slug);
    const dir = this.getPersonaDir(safeSlug);
    await fs.mkdir(dir, { recursive: true });
    const trimmed = posts.slice(0, 60);
    await writeFileAtomic(
      path.join(dir, 'moments.json'),
      JSON.stringify(trimmed, null, 2),
      'utf-8'
    );
    return trimmed;
  }

  async updateMoments(
    slug: string,
    mutator: (current: MomentPost[]) => MomentPost[] | Promise<MomentPost[]>
  ): Promise<MomentPost[]> {
    const safeSlug = sanitizeSlug(slug);
    return this.withLock(`moments:${safeSlug}`, async () => {
      const current = await this.getMoments(safeSlug);
      const next = await mutator(current);
      return this.saveMoments(safeSlug, next);
    });
  }

  async getMyMoments(): Promise<MyMoment[]> {
    const parsed = await readJsonSafe<MyMoment[]>(path.join(this.dataDir, 'my-moments.json'), []);
    return Array.isArray(parsed) ? parsed : [];
  }

  /** mutator 原样返回同一个数组表示不用保存 */
  async updateMyMoments(mutator: (current: MyMoment[]) => MyMoment[]): Promise<void> {
    await this.withLock('my-moments', async () => {
      const file = path.join(this.dataDir, 'my-moments.json');
      // 读不了就停下，不能用空的盖掉你发过的
      const parsed = await readJsonSafe<MyMoment[]>(file, [], { strict: true });
      const current = Array.isArray(parsed) ? parsed : [];
      const next = mutator(current);
      if (next === current) return;
      await fs.mkdir(this.dataDir, { recursive: true });
      await writeFileAtomic(file, JSON.stringify(next, null, 2), 'utf-8');
    });
  }

  async getSceneAssets(slug: string): Promise<SceneAsset[]> {
    const safeSlug = sanitizeSlug(slug);
    const filePath = path.join(this.getPersonaDir(safeSlug), 'assets.json');
    const parsed = await readJsonSafe<SceneAsset[]>(filePath, []);
    return Array.isArray(parsed) ? parsed : [];
  }

  async saveSceneAssets(slug: string, assets: SceneAsset[]): Promise<SceneAsset[]> {
    const safeSlug = sanitizeSlug(slug);
    const dir = this.getPersonaDir(safeSlug);
    await fs.mkdir(dir, { recursive: true });
    const trimmed = assets.slice(0, 30);
    await writeFileAtomic(
      path.join(dir, 'assets.json'),
      JSON.stringify(trimmed, null, 2),
      'utf-8'
    );
    return trimmed;
  }

  async updateSceneAssets(
    slug: string,
    mutator: (current: SceneAsset[]) => SceneAsset[] | Promise<SceneAsset[]>
  ): Promise<SceneAsset[]> {
    const safeSlug = sanitizeSlug(slug);
    return this.withLock(`assets:${safeSlug}`, async () => {
      const current = await this.getSceneAssets(safeSlug);
      const next = await mutator(current);
      // 后台自动沉淀可能晚于删除角色才完成：角色目录已不存在时不再重建
      if (!(await fileExists(this.getPersonaDir(safeSlug)))) return next;
      return this.saveSceneAssets(safeSlug, next);
    });
  }

  async getWorld(slug: string): Promise<WorldState> {
    const safeSlug = sanitizeSlug(slug);
    const parsed = await readJsonSafe<WorldState>(path.join(this.getPersonaDir(safeSlug), 'world.json'), {
      entries: [],
    });
    return isRecord(parsed) && Array.isArray(parsed.entries) ? parsed : { entries: [] };
  }

  /** 原子地读 → 改 → 写世界设定；角色目录已删除时不再建回来 */
  async updateWorld(
    slug: string,
    mutator: (current: WorldState) => WorldState | Promise<WorldState>
  ): Promise<WorldState> {
    const safeSlug = sanitizeSlug(slug);
    return this.withLock(`world:${safeSlug}`, async () => {
      const current = await this.getWorld(safeSlug);
      const next = await mutator(current);
      const dir = this.getPersonaDir(safeSlug);
      if (!(await fileExists(dir))) return next;
      await writeFileAtomic(path.join(dir, 'world.json'), JSON.stringify(next, null, 2));
      return next;
    });
  }

  /** 「日子」：到点提醒与每年的生日、纪念日 */
  async getDates(slug: string): Promise<PersonaDate[]> {
    const parsed = await readJsonSafe<{ items?: PersonaDate[] }>(
      path.join(this.getPersonaDir(sanitizeSlug(slug)), 'dates.json'),
      {}
    );
    return isRecord(parsed) && Array.isArray(parsed.items) ? parsed.items : [];
  }

  /** 原子地读 → 改 → 写；mutator 原样返回同一个数组时不写文件，角色目录已删除时不再建回来 */
  async updateDates(
    slug: string,
    mutator: (current: PersonaDate[]) => PersonaDate[] | Promise<PersonaDate[]>
  ): Promise<PersonaDate[]> {
    const safeSlug = sanitizeSlug(slug);
    return this.withLock(`dates:${safeSlug}`, async () => {
      const current = await this.getDates(safeSlug);
      const next = await mutator(current);
      const dir = this.getPersonaDir(safeSlug);
      if (next === current || !(await fileExists(dir))) return next;
      await writeFileAtomic(path.join(dir, 'dates.json'), JSON.stringify({ items: next }, null, 2));
      return next;
    });
  }

  async getMemoryState(slug: string): Promise<ConversationMemoryState> {
    const safeSlug = sanitizeSlug(slug);
    const parsed = await readJsonSafe<ConversationMemoryState>(
      path.join(this.getPersonaDir(safeSlug), 'memory-state.json'),
      {}
    );
    return isRecord(parsed) ? parsed : {};
  }

  async updateMemoryState(
    slug: string,
    mutator: (current: ConversationMemoryState) => ConversationMemoryState | Promise<ConversationMemoryState>
  ): Promise<ConversationMemoryState> {
    const safeSlug = sanitizeSlug(slug);
    return this.withLock(`memory-state:${safeSlug}`, async () => {
      const current = await this.getMemoryState(safeSlug);
      const next = await mutator(current);
      const dir = this.getPersonaDir(safeSlug);
      // 后台维护可能晚于删除角色才完成：角色目录已不存在时不要再把它建回来
      const exists = await fs
        .stat(dir)
        .then((st) => st.isDirectory())
        .catch(() => false);
      if (!exists) return next;
      await writeFileAtomic(path.join(dir, 'memory-state.json'), JSON.stringify(next, null, 2), 'utf-8');
      return next;
    });
  }

  // ---------------- 群聊（主 bot 发起） ----------------

  private getGroupsDir(): string {
    return path.join(this.dataDir, 'groups');
  }

  private getGroupDir(id: string): string {
    return path.join(this.getGroupsDir(), sanitizeSlug(id));
  }

  /**
   * 旧版把所有群放在一个 groups.json 里；多个进程同时建群会互相覆盖。
   * 现在每个群单独存 groups/<id>/group.json。首次读取时把旧索引迁过来，旧文件改名留作备份。
   */
  private groupIndexMigrated = false;

  private async migrateLegacyGroupIndex(): Promise<void> {
    if (this.groupIndexMigrated) return;
    const legacyPath = path.join(this.getGroupsDir(), 'groups.json');
    const legacy = await readJsonSafe<GroupChat[] | null>(legacyPath, null);
    if (Array.isArray(legacy)) {
      for (const g of legacy) {
        if (!g?.id) continue;
        const file = path.join(this.getGroupDir(g.id), 'group.json');
        if (!(await fileExists(file))) {
          await fs.mkdir(this.getGroupDir(g.id), { recursive: true });
          await writeFileAtomic(file, JSON.stringify(g, null, 2));
        }
      }
      await renameFile(legacyPath, path.join(this.getGroupsDir(), 'groups.legacy-backup.json')).catch(() => {});
    }
    this.groupIndexMigrated = true;
  }

  private async readGroupFile(id: string): Promise<GroupChat | null> {
    const parsed = await readJsonSafe<GroupChat | null>(path.join(this.getGroupDir(id), 'group.json'), null);
    return parsed && isRecord(parsed) && typeof parsed.id === 'string' ? parsed : null;
  }

  private async writeGroupFile(group: GroupChat): Promise<void> {
    await fs.mkdir(this.getGroupDir(group.id), { recursive: true });
    await writeFileAtomic(path.join(this.getGroupDir(group.id), 'group.json'), JSON.stringify(group, null, 2));
  }

  async listGroups(): Promise<GroupChat[]> {
    await this.migrateLegacyGroupIndex();
    const entries = await fs.readdir(this.getGroupsDir(), { withFileTypes: true }).catch(() => []);
    const groups = (
      await Promise.all(entries.filter((e) => e.isDirectory()).map((e) => this.readGroupFile(e.name)))
    ).filter((g): g is GroupChat => Boolean(g));
    return groups
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .slice(0, 50);
  }

  async getGroup(id: string): Promise<GroupChat | null> {
    await this.migrateLegacyGroupIndex();
    return this.readGroupFile(sanitizeSlug(id));
  }

  async createGroup(input: {
    name: string;
    memberSlugs: string[];
    topic?: string;
  }): Promise<GroupChat> {
    await this.migrateLegacyGroupIndex();
    const nowIso = new Date().toISOString();
    const group: GroupChat = {
      id: `group-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: input.name.trim().slice(0, 30) || '新群聊',
      topic: input.topic?.trim().slice(0, 120) || undefined,
      memberSlugs: Array.from(new Set(input.memberSlugs.map((s) => sanitizeSlug(s)))).slice(0, 8),
      pendingKickoff: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await this.writeGroupFile(group);
    return group;
  }

  async updateGroup(
    id: string,
    patch: Partial<Pick<GroupChat, 'name' | 'topic' | 'memberSlugs' | 'pendingKickoff' | 'lastMessage' | 'ambientLog'>>
  ): Promise<GroupChat | null> {
    const safeId = sanitizeSlug(id);
    await this.migrateLegacyGroupIndex();
    return this.withLock(`group:${safeId}`, async () => {
      const current = await this.readGroupFile(safeId);
      if (!current) return null;
      const next: GroupChat = { ...current, ...patch, updatedAt: new Date().toISOString() };
      await this.writeGroupFile(next);
      return next;
    });
  }

  async deleteGroup(id: string): Promise<boolean> {
    const safeId = sanitizeSlug(id);
    await this.migrateLegacyGroupIndex();
    return this.withLock(`group:${safeId}`, async () => {
      if (!(await this.readGroupFile(safeId))) return false;
      await fs.rm(this.getGroupDir(safeId), { recursive: true, force: true });
      return true;
    });
  }

  async getGroupMemory(id: string): Promise<GroupMemoryState> {
    const parsed = await readJsonSafe<GroupMemoryState>(path.join(this.getGroupDir(id), 'memory-state.json'), {});
    return isRecord(parsed) ? parsed : {};
  }

  async updateGroupMemory(
    id: string,
    mutator: (current: GroupMemoryState) => GroupMemoryState | Promise<GroupMemoryState>
  ): Promise<GroupMemoryState> {
    // 和删群同一把锁：后台整理完时群已经删了，就不要再把目录建回来
    return this.withLock(`group:${sanitizeSlug(id)}`, async () => {
      const current = await this.getGroupMemory(id);
      const next = await mutator(current);
      if (next === current || !(await this.readGroupFile(id))) return next;
      await writeFileAtomic(path.join(this.getGroupDir(id), 'memory-state.json'), JSON.stringify(next, null, 2), 'utf-8');
      return next;
    });
  }

  async getGroupConversation(id: string, limit = 100): Promise<ConversationMessage[]> {
    const messages = await readJsonSafe<ConversationMessage[]>(
      path.join(this.getGroupDir(id), 'conversations.json'),
      []
    );
    const list = Array.isArray(messages) ? messages : [];
    return externalizePhotos(limit > 0 ? list.slice(-limit) : list);
  }

  private async writeGroupConversationFile(id: string, messages: ConversationMessage[]): Promise<void> {
    await writeRecentMessages(this.getGroupDir(id), messages, RECENT_GROUP_LIMIT);
  }

  /** 覆盖最近的群聊；传空数组 = 清空，移进回收区 */
  async saveGroupConversation(id: string, messages: ConversationMessage[]): Promise<void> {
    if (messages.length === 0) {
      await this.clearGroupConversation(id);
      return;
    }
    return this.withLock(`group-conv:${sanitizeSlug(id)}`, () => this.writeGroupConversationFile(id, messages));
  }

  /** 清空群聊：记录移进回收区保留 7 天，返回回收编号 */
  async clearGroupConversation(id: string): Promise<string | null> {
    return this.withLock(`group-conv:${sanitizeSlug(id)}`, async () => {
      const { summary } = await this.getGroupMemory(id);
      const clearedId = await moveToCleared(this.getGroupDir(id), await this.getGroupConversation(id, 0), { summary });
      await this.writeGroupConversationFile(id, []);
      await this.updateGroupMemory(id, (state) => (state.summary ? { ...state, summary: undefined } : state));
      return clearedId;
    });
  }

  async restoreGroupConversation(id: string, clearedId: string): Promise<boolean> {
    return this.withLock(`group-conv:${sanitizeSlug(id)}`, async () => {
      const recent = await this.getGroupConversation(id, 0);
      const restored = await restoreCleared(this.getGroupDir(id), clearedId, recent);
      if (!restored) return false;
      await this.writeGroupConversationFile(id, restored.messages.slice(-RECENT_GROUP_LIMIT));
      const old = isRecord(restored.extra) ? (restored.extra as GroupMemoryState).summary : undefined;
      if (old) {
        // 清空之后又记下的接在后面
        await this.updateGroupMemory(id, ({ summary: cur, ...state }) => ({
          ...state,
          summary: { ...(cur ?? old), text: [old.text, cur?.text].filter(Boolean).join('\n') },
        }));
      }
      return true;
    });
  }

  /** 完整群聊记录（归档 + 最近），按先后顺序 */
  async getFullGroupConversation(id: string): Promise<ConversationMessage[]> {
    return this.withLock(`group-conv:${sanitizeSlug(id)}`, async () =>
      joinHistory(await externalizePhotos(await readArchive(this.getGroupDir(id))), await this.getGroupConversation(id, 0))
    );
  }

  async findGroupMessage(id: string, messageId: string): Promise<ConversationMessage | undefined> {
    return (
      (await this.getGroupConversation(id, 0)).find((m) => m.id === messageId) ??
      (await this.getFullGroupConversation(id)).find((m) => m.id === messageId)
    );
  }

  /** 在锁内修改群聊里的一条消息（生图回写等） */
  async updateGroupMessage(
    id: string,
    messageId: string,
    mutator: (msg: ConversationMessage) => ConversationMessage
  ): Promise<ConversationMessage | null> {
    return this.withLock(`group-conv:${sanitizeSlug(id)}`, async () => {
      const recent = await this.getGroupConversation(id, 0);
      return updateMessageIn(this.getGroupDir(id), recent, messageId, mutator, RECENT_GROUP_LIMIT);
    });
  }

  /** 群聊重新生成 / 改了重发：在同一把锁里把旧的一轮换成新的。userId 只在改了重发时给，换掉你原来那句 */
  async replaceGroupTurn(
    id: string,
    old: { userId?: string; replyIds: string[] },
    newMessages: ConversationMessage[]
  ): Promise<void> {
    const replies = new Set(old.replyIds);
    await this.withLock(`group-conv:${sanitizeSlug(id)}`, async () => {
      const existing = await this.getGroupConversation(id, 0);
      const kept = existing.filter((m) => (m.role === 'user' ? m.id !== old.userId : !replies.has(m.id)));
      await this.writeGroupConversationFile(id, [...kept, ...newMessages]);
    });
  }

  async appendGroupMessages(
    id: string,
    newMessages: ConversationMessage[]
  ): Promise<ConversationMessage[]> {
    return this.withLock(`group-conv:${sanitizeSlug(id)}`, async () => {
      const existing = await this.getGroupConversation(id, 0);
      const merged = [...existing, ...newMessages];
      await this.writeGroupConversationFile(id, merged);
      return merged.slice(-RECENT_GROUP_LIMIT);
    });
  }
}

export const storageRepo = new UnifiedStorageRepository(
  EXES_DIR,
  path.dirname(SETTINGS_FILE)
);
