/**
 * 模型调用的用量日志。所有调用模型、生图、搜索服务的地方都要包在 meterCall 里。
 * 每天一个文件（.data/usage/2026-12-24.jsonl），保留 30 天，只存在本机，不进备份。
 * 记录失败只打日志，不影响调用本身。
 */
import { fs, path } from '@/lib/node-io';
import { resolveDataRoot } from '@/lib/storage/repository';
import type { RuntimeSettings } from '@/lib/storage/types';
import {
  DEFAULT_BACKGROUND_LIMITS,
  estimateTokens,
  USAGE_PURPOSES,
  USAGE_RETENTION_DAYS,
  type BackgroundTask,
  type UsageEntry,
  type UsageKind,
  type UsagePurpose,
  type UsageRow,
} from './types';

const usageDir = () => path.join(resolveDataRoot(), '.data', 'usage');
const FILE_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** 含今天在内，最近 days 天里最早的一天 */
const firstDay = (days: number, now: Date) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1));

let queue: Promise<void> = Promise.resolve();

function append(entry: UsageEntry): void {
  queue = queue
    .then(async () => {
      const dir = usageDir();
      await fs.mkdir(dir, { recursive: true });
      await fs.appendFile(path.join(dir, `${dayKey(new Date(entry.at))}.jsonl`), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    })
    .catch((err) => console.warn('[usage] 这次用量没记上：', (err as NodeJS.ErrnoException)?.code ?? 'unknown'));
}

export interface CallMeta {
  purpose: UsagePurpose;
  kind: UsageKind;
  model: string;
  background?: boolean;
}

interface CallReport {
  /** 发出和收到的文字，只用来估算长度，不会写进日志 */
  inputText?: string;
  outputText?: string;
  /** 接口返回的 usage 字段 */
  usage?: unknown;
  /** 没有抛错但其实没成功 */
  failed?: boolean;
}

const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);

function tokensOf(r: CallReport): Pick<UsageEntry, 'input' | 'output' | 'estimated'> {
  const u = (r.usage && typeof r.usage === 'object' ? r.usage : {}) as Record<string, unknown>;
  const input = count(u.prompt_tokens ?? u.input_tokens);
  const output = count(u.completion_tokens ?? u.output_tokens);
  // 有的网关固定返回 0，当作没返回
  if (input || output) return { input: input ?? 0, output: output ?? 0 };
  if (r.inputText === undefined) return {};
  return { input: estimateTokens(r.inputText), output: estimateTokens(r.outputText ?? ''), estimated: true };
}

/** 执行一次调用并记下用途、模型、耗时、成败和用量；结果与异常原样交回 */
export async function meterCall<T>(meta: CallMeta, fn: (report: (r: CallReport) => void) => Promise<T>): Promise<T> {
  const started = Date.now();
  let reported: CallReport = {};
  const finish = (status: UsageEntry['status']) => {
    try {
      append({
        at: new Date(started).toISOString(),
        purpose: meta.purpose,
        kind: meta.kind,
        model: meta.model.slice(0, 80),
        ms: Date.now() - started,
        status,
        ...(status === 'fail' ? {} : tokensOf(reported)),
        ...(meta.background ? { background: true } : {}),
      });
    } catch {
      // 记录出错不影响调用
    }
  };
  try {
    const result = await fn((r) => {
      reported = { ...reported, ...r };
    });
    finish(reported.failed ? 'fail' : 'ok');
    return result;
  } catch (err) {
    finish((err as Error)?.name === 'AbortError' ? 'stopped' : 'fail');
    throw err;
  }
}

async function readDay(date: string): Promise<UsageEntry[]> {
  const raw = await fs.readFile(path.join(usageDir(), `${date}.jsonl`), 'utf-8').catch(() => '');
  return raw.split('\n').flatMap((line) => {
    try {
      const e = JSON.parse(line) as UsageEntry;
      return e && Object.hasOwn(USAGE_PURPOSES, e.purpose) ? [e] : [];
    } catch {
      return []; // 空行，或断电时写了一半的行
    }
  });
}

/** 最近几天按「天 × 用途」合计，新的在前 */
export async function readUsage(days: number, now = new Date()): Promise<UsageRow[]> {
  await queue;
  const from = firstDay(days, now);
  const names = await fs.readdir(usageDir()).catch(() => [] as string[]);
  const dates = names.flatMap((n) => n.match(FILE_RE)?.[1] ?? []).filter((d) => d >= from).sort().reverse();
  const rows: UsageRow[] = [];
  for (const date of dates) {
    const byPurpose = new Map<UsagePurpose, UsageRow>();
    for (const e of await readDay(date)) {
      const row = byPurpose.get(e.purpose) ?? {
        date, purpose: e.purpose, calls: 0, failed: 0, images: 0, textOk: 0, textMs: 0, tokens: 0, estimated: false,
      };
      byPurpose.set(e.purpose, row);
      row.calls += 1;
      if (e.status === 'fail') row.failed += 1;
      if (e.kind === 'image' && e.status === 'ok') row.images += 1;
      if (e.kind === 'text' && e.status === 'ok') {
        row.textOk += 1;
        row.textMs += count(e.ms) ?? 0;
      }
      row.tokens += (count(e.input) ?? 0) + (count(e.output) ?? 0);
      row.estimated ||= Boolean(e.estimated);
    }
    rows.push(...byPurpose.values());
  }
  return rows;
}

/** 删掉超过保留期的日志；只认本模块的文件名 */
export async function purgeOldUsage(now = new Date()): Promise<number> {
  const from = firstDay(USAGE_RETENTION_DAYS, now);
  const names = await fs.readdir(usageDir()).catch(() => [] as string[]);
  const old = names.filter((n) => (n.match(FILE_RE)?.[1] ?? from) < from);
  await Promise.all(old.map((n) => fs.rm(path.join(usageDir(), n), { force: true })));
  return old.length;
}

/** 正在进行、可能还没写进日志的后台任务，防止几个角色同时开始时超出上限 */
const running: Record<BackgroundTask, number> = { moments: 0, world: 0, memory: 0, photoNote: 0 };

/** 后台任务调用模型前先过这里：被关掉或今天次数用完时不执行，返回 undefined */
export async function runInBackground<T>(
  task: BackgroundTask,
  settings: Pick<RuntimeSettings, 'backgroundLimits'>,
  fn: () => Promise<T>
): Promise<T | undefined> {
  const limit = settings.backgroundLimits?.[task] ?? DEFAULT_BACKGROUND_LIMITS[task];
  if (!limit.enabled) return undefined;
  if (limit.dailyMax > 0) {
    await queue;
    // 每次任务只有一次文字调用；没成功的不算
    const used = (await readDay(dayKey(new Date()))).filter(
      (e) => e.background && e.purpose === task && e.kind === 'text' && e.status === 'ok'
    ).length;
    if (used + running[task] >= limit.dailyMax) return undefined;
  }
  running[task] += 1;
  try {
    return await fn();
  } finally {
    // 等日志写完再让出名额
    await queue;
    running[task] -= 1;
  }
}
