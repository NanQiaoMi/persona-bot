import { classifyMessageScene } from '@/lib/persona/few-shot';
import type { CorpusLine } from './types';

/**
 * 代表性采样：给模型看的「TA 原话摘录」。
 * - 按时间切成若干段，每段都要有代表，避免只看到开头几天
 * - 段内按「场景 × 长短」分桶轮流挑，避免全是「哈哈」或全是长段吐槽
 * - 规范化去重；以字数预算（默认约 4000 字）而不是句数控制总量
 * 全程确定性（不用随机数），同一份记录每次结果一致，方便测试与复现。
 */

const MEDIA_PLACEHOLDER = /^\[(?:图片|表情|语音|视频|动画表情|链接|文件|位置|名片|红包|转账|Sticker|Photo|Image)\]$/i;

function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s，。！？、,.!?~～…"'“”]/g, '')
    .replace(/哈{2,}/g, '哈哈');
}

function lengthBucket(len: number): 'short' | 'mid' | 'long' {
  if (len <= 6) return 'short';
  if (len <= 20) return 'mid';
  return 'long';
}

/** 等距取样下标：在 [0, length) 里尽量均匀地取 count 个 */
export function evenlySpacedIndices(length: number, count: number): number[] {
  if (count <= 0 || length <= 0) return [];
  if (count >= length) return Array.from({ length }, (_, i) => i);
  const step = length / count;
  return Array.from({ length: count }, (_, i) => Math.min(length - 1, Math.floor(i * step + step / 2)));
}

/** 把一组元素按时间顺序均匀抽到不超过 cap 个 */
export function evenlySample<T>(items: T[], cap: number): T[] {
  if (items.length <= cap) return items.slice();
  return evenlySpacedIndices(items.length, cap).map((index) => items[index]);
}

export interface SampleOptions {
  /** 总字数预算，默认 4000 */
  charBudget?: number;
  /** 时间分段数，默认 8 */
  segments?: number;
  /** 单句最长字数，超过的不入选（太长的段落不像日常口吻），默认 80 */
  maxLineLength?: number;
}

export function sampleRepresentativeLines(lines: CorpusLine[], options: SampleOptions = {}): string[] {
  const charBudget = options.charBudget ?? 4000;
  const segmentCount = Math.max(1, options.segments ?? 8);
  const maxLineLength = options.maxLineLength ?? 80;

  const usable = lines.filter((line) => {
    const text = line.text.trim();
    const len = Array.from(text).length;
    return len >= 2 && len <= maxLineLength && !MEDIA_PLACEHOLDER.test(text);
  });
  if (usable.length === 0) return [];

  // 1. 按时间（lines 已按时间升序）均匀切段
  const segmentSize = Math.ceil(usable.length / segmentCount);
  const segmentQueues: string[][] = [];
  for (let start = 0; start < usable.length; start += segmentSize) {
    const segment = usable.slice(start, start + segmentSize);
    // 2. 段内按 场景 × 长短 分桶，每桶内等距排序后轮流出队
    const buckets = new Map<string, string[]>();
    for (const line of segment) {
      const text = line.text.trim();
      const key = `${classifyMessageScene(text)}|${lengthBucket(Array.from(text).length)}`;
      const bucket = buckets.get(key) || [];
      bucket.push(text);
      buckets.set(key, bucket);
    }
    const spreadBuckets = Array.from(buckets.values()).map((bucket) =>
      evenlySpacedIndices(bucket.length, bucket.length)
        .sort((a, b) => {
          // 先取中位附近，再向两侧扩散，避免每段都挑第一句
          const mid = (bucket.length - 1) / 2;
          return Math.abs(a - mid) - Math.abs(b - mid) || a - b;
        })
        .map((index) => bucket[index])
    );
    const queue: string[] = [];
    let added = true;
    for (let round = 0; added; round += 1) {
      added = false;
      for (const bucket of spreadBuckets) {
        if (round < bucket.length) {
          queue.push(bucket[round]);
          added = true;
        }
      }
    }
    segmentQueues.push(queue);
  }

  // 3. 各段轮流出一句，直到用完字数预算
  const picked: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  let progressed = true;
  for (let round = 0; progressed; round += 1) {
    progressed = false;
    for (const queue of segmentQueues) {
      if (round >= queue.length) continue;
      progressed = true;
      const text = queue[round];
      const key = normalizeForDedupe(text);
      if (!key || seen.has(key)) continue;
      const cost = Array.from(text).length + 4; // 加上列表符号与引号的开销
      if (used + cost > charBudget) return picked;
      seen.add(key);
      picked.push(text);
      used += cost;
    }
  }
  return picked;
}
