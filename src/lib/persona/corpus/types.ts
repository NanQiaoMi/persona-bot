import type { ChatFormat } from '@/lib/parsers';
import type { FewShotScene } from '@/lib/persona/spec';

/** TA 的一条文本发言；t 为 ISO 时间，原文没有时间时为空串 */
export interface CorpusLine {
  t: string;
  text: string;
}

/** 一组真实的「你说 → TA 回」：TA 连发的几条保留为数组，体现分条习惯 */
export interface CorpusPair {
  t: string;
  user: string;
  reply: string[];
  scene: FewShotScene;
}

export interface CorpusPhrase {
  phrase: string;
  count: number;
}

export interface CorpusStats {
  /** 非系统消息总数 */
  total: number;
  /** TA 的文本发言数 */
  targetText: number;
  /** 「你」（或群聊里除 TA 外所有人）的文本发言数 */
  selfText: number;
  dateRange: { start: string | null; end: string | null };
  /** TA 在 0~23 点各时段的发言数 */
  activeHours: number[];
  /** TA 单条消息平均字数 */
  avgLen: number;
  /** TA 每次接话平均连发几条 */
  avgBubblesPerTurn: number;
}

/**
 * 语料包：规则把整份聊天记录压成的代表性材料。
 * 持久化到 exes/{slug}/corpus.json —— 只存本机，不进 Git、不上传、不打日志。
 */
export interface PersonaCorpus {
  version: 1;
  source: { format: ChatFormat; importedAt: string; filenames: string[] };
  targetName: string;
  selfName: string | null;
  stats: CorpusStats;
  /** TA 的全部文本发言（上限 20000 条，超出按时间均匀抽样） */
  targetLines: CorpusLine[];
  /** 上限 300 对 */
  pairs: CorpusPair[];
  /** 上限 20 */
  catchphrases: CorpusPhrase[];
  /** TA 怎么称呼你（如「宝」「笨蛋」「老王」） */
  nicknamesForSelf: string[];
}

export const CORPUS_TARGET_LINES_CAP = 20000;
export const CORPUS_PAIRS_CAP = 300;
export const CORPUS_CATCHPHRASES_CAP = 20;
