import type { ParsedChatMessage } from '@/lib/parsers';
import { classifyMessageScene } from '@/lib/persona/few-shot';
import type { FewShotScene, PersonaFewShotExample } from '@/lib/persona/spec';
import type { CorpusPair } from './types';
import { CORPUS_PAIRS_CAP } from './types';

/**
 * 真实对话对：「你」的一条或连续几条 → 紧接着 TA 的连续几条。
 * 两侧间隔都要 < 30 分钟才算同一轮；原文没有时间时只看先后顺序。
 */

const MAX_GAP_MS = 30 * 60 * 1000;
const MAX_USER_MESSAGES = 3;
const MAX_REPLY_MESSAGES = 4;
const MEDIA_ONLY = /^(?:\[[^\]]{1,8}\]\s*)+$/;

interface Turn {
  side: 'target' | 'user';
  messages: ParsedChatMessage[];
}

function gapOk(a: ParsedChatMessage, b: ParsedChatMessage): boolean {
  if (!a.hasTimestamp || !b.hasTimestamp) return true;
  return Math.abs(b.timestamp.getTime() - a.timestamp.getTime()) < MAX_GAP_MS;
}

/** 把消息切成「同一方连续说话」的轮次；中途间隔超过 30 分钟也断开 */
function buildTurns(
  messages: ParsedChatMessage[],
  isTarget: (sender: string) => boolean,
  isUser: (sender: string) => boolean
): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    if (message.isSystem || message.type !== 'text') continue;
    const side = isTarget(message.sender) ? 'target' : isUser(message.sender) ? 'user' : null;
    if (!side) continue;
    const last = turns[turns.length - 1];
    const lastMessage = last?.messages[last.messages.length - 1];
    if (last && last.side === side && lastMessage && gapOk(lastMessage, message)) {
      last.messages.push(message);
    } else {
      turns.push({ side, messages: [message] });
    }
  }
  return turns;
}

/** 一对的「示范价值」：回复长度适中、不是纯表情/图片、你那边也说了点什么 */
function pairQuality(user: string, reply: string[]): number {
  const replyLen = reply.reduce((sum, item) => sum + Array.from(item).length, 0);
  const userLen = Array.from(user).length;
  let score = 0;
  if (replyLen >= 4 && replyLen <= 60) score += 2;
  else if (replyLen > 60 && replyLen <= 120) score += 1;
  if (userLen >= 3 && userLen <= 60) score += 1;
  if (reply.length >= 2) score += 0.5; // 连发能体现分条习惯
  return score;
}

function toPair(candidate: CorpusPair & { quality: number; order: number }): CorpusPair {
  return { t: candidate.t, user: candidate.user, reply: candidate.reply, scene: candidate.scene };
}

export function buildPairs(
  messages: ParsedChatMessage[],
  isTarget: (sender: string) => boolean,
  isUser: (sender: string) => boolean,
  cap = CORPUS_PAIRS_CAP
): CorpusPair[] {
  const turns = buildTurns(messages, isTarget, isUser);
  const candidates: Array<CorpusPair & { quality: number; order: number }> = [];

  for (let i = 0; i + 1 < turns.length; i += 1) {
    const userTurn = turns[i];
    const replyTurn = turns[i + 1];
    if (userTurn.side !== 'user' || replyTurn.side !== 'target') continue;
    const lastUser = userTurn.messages[userTurn.messages.length - 1];
    if (!gapOk(lastUser, replyTurn.messages[0])) continue;

    const userText = userTurn.messages
      .slice(-MAX_USER_MESSAGES)
      .map((message) => message.content.trim())
      .filter((text) => text && !MEDIA_ONLY.test(text))
      .join('\n')
      .slice(0, 160);
    const reply = replyTurn.messages
      .slice(0, MAX_REPLY_MESSAGES)
      .map((message) => message.content.trim().slice(0, 100))
      .filter(Boolean);
    if (!userText || reply.length === 0 || reply.every((text) => MEDIA_ONLY.test(text))) continue;

    candidates.push({
      t: replyTurn.messages[0].hasTimestamp ? replyTurn.messages[0].timestamp.toISOString() : '',
      user: userText,
      reply,
      scene: classifyMessageScene(userText),
      quality: pairQuality(userText, reply),
      order: candidates.length,
    });
  }

  if (candidates.length <= cap) {
    return candidates.map(toPair);
  }

  // 按场景分别保留质量最好的若干对，保证各类场景都有代表
  const byScene = new Map<FewShotScene, typeof candidates>();
  for (const candidate of candidates) {
    const list = byScene.get(candidate.scene) || [];
    list.push(candidate);
    byScene.set(candidate.scene, list);
  }
  const perScene = Math.ceil(cap / byScene.size);
  let picked: typeof candidates = [];
  for (const list of byScene.values()) {
    picked.push(...list.slice().sort((a, b) => b.quality - a.quality || a.order - b.order).slice(0, perScene));
  }
  if (picked.length > cap) {
    picked = picked.sort((a, b) => b.quality - a.quality || a.order - b.order).slice(0, cap);
  }
  return picked
    .sort((a, b) => a.order - b.order)
    .map(toPair);
}

/**
 * 从真实对话对里挑示范对话（few-shot）：每个场景 1~2 组，总数 ≤ max。
 * 优先挑长度适中、非纯表情的；同场景里取时间上分散的。
 */
export function selectFewShotsFromPairs(pairs: CorpusPair[], max = 8): PersonaFewShotExample[] {
  if (pairs.length === 0 || max <= 0) return [];
  const scenes: FewShotScene[] = ['daily', 'tease', 'comfort', 'conflict', 'disagree'];
  const byScene = new Map<FewShotScene, CorpusPair[]>();
  for (const pair of pairs) {
    const userLen = Array.from(pair.user).length;
    const replyLen = pair.reply.join('').length;
    if (userLen > 60 || replyLen < 2 || replyLen > 120) continue;
    const list = byScene.get(pair.scene) || [];
    list.push(pair);
    byScene.set(pair.scene, list);
  }

  const toExample = (pair: CorpusPair): PersonaFewShotExample => ({
    scene: pair.scene,
    user: pair.user.replace(/\n/g, ' / ').slice(0, 100),
    // 连发用 [BURST] 连接，和对话时的分条协议一致
    assistant: pair.reply.join(' [BURST] ').slice(0, 140),
    source: 'chatlog',
  });

  const picked: PersonaFewShotExample[] = [];
  // 第一轮每个场景 1 组，第二轮再补 1 组
  for (let round = 0; round < 2 && picked.length < max; round += 1) {
    for (const scene of scenes) {
      const list = (byScene.get(scene) || [])
        .slice()
        .sort((a, b) => pairQuality(b.user, b.reply) - pairQuality(a.user, a.reply));
      if (round >= list.length || picked.length >= max) continue;
      // 第二轮从排名靠后一半开始找，拉开时间与内容差异；同一句开场白不重复用
      const from = round === 0 ? 0 : Math.max(1, Math.floor(list.length / 2));
      const candidate = list
        .slice(from)
        .find((pair) => !picked.some((shot) => shot.user === toExample(pair).user));
      if (candidate) picked.push(toExample(candidate));
    }
  }
  return picked;
}
