/**
 * 你发的朋友圈：存在 .data/my-moments.json，每条带着「谁能看到」。
 *
 * 发布时按各人性格排好谁点赞、谁评论、什么时候（错开），到点再执行；评论由模型写，写不出就只点赞，不用套话。
 * 看不到的角色：不参与互动，单聊提示词里也没有这条。群里一律不提，免得当着看不到的人说出来。
 */
import crypto from 'crypto';
import { isUserPhotoFile } from '@/lib/media/user-photo';
import { loadLocalImageAsDataUrl } from '@/lib/persona/appearance-evolution';
import { getPresenceState } from '@/lib/persona/daily-rhythm';
import { writeMomentComment } from '@/lib/persona/moment-comment';
import { MY_MOMENT_LIMIT, type MyMomentView } from '@/lib/persona/moment-view';
import { resolvePersonalityTraits } from '@/lib/persona/traits';
import { describePhoto } from '@/lib/media/photo-note';
import { resolveLlmConfig } from '@/lib/llm/client';
import { storageRepo } from '@/lib/storage/repository';
import type { MomentComment, MyMoment, MyMomentReaction, PersonaRecord } from '@/lib/storage/types';
import { runInBackground } from '@/lib/usage/usage-log';

/** 每条最多几个角色评论 */
export const MAX_COMMENTERS = 3;
const MINUTE = 60_000;

const newId = (prefix: string) => `${prefix}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;

export function canSeeMoment(post: Pick<MyMoment, 'visibleTo'>, persona: { slug: string; isMaster?: boolean }): boolean {
  if (persona.isMaster || persona.slug === 'master-bot') return false;
  return post.visibleTo === 'all' || post.visibleTo.includes(persona.slug);
}

/** 还没到点的安排不给页面看，免得提前剧透 */
export function toView({ id, content, imageUrl, visibleTo, likes, comments, createdAt }: MyMoment): MyMomentView {
  return { id, content, imageUrl, visibleTo, likes, comments, createdAt };
}

export async function listMyMoments(): Promise<MyMomentView[]> {
  return (await storageRepo.getMyMoments()).map(toView);
}

/** 错开的时间：多数在前十几分钟，少数更晚；正在睡就顺延到醒来之后 */
function reactAt(persona: PersonaRecord, now: Date, random: () => number): string {
  let at = now.getTime() + (1 + random() ** 2 * 44) * MINUTE;
  for (let i = 0; i < 14 && getPresenceState(persona, new Date(at)).availability === 'asleep'; i += 1) at += 60 * MINUTE;
  return new Date(at).toISOString();
}

/** 按性格决定点赞、评论还是不理：外向、随和、关系近的更爱互动；正在闹别扭的不理你 */
export function planReactions(viewers: PersonaRecord[], now: Date, random: () => number = Math.random): MyMomentReaction[] {
  const ranked = viewers
    .filter((p) => (p.emotionState?.sulking?.level ?? 0) < 1)
    .map((persona) => {
      const t = resolvePersonalityTraits(persona);
      return { persona, interest: 0.25 * t.extraversion + 0.25 * t.agreeableness + 0.5 * Math.min(1, persona.intimacy / 100) };
    })
    .sort((a, b) => b.interest - a.interest);
  const plan: MyMomentReaction[] = [];
  let commenters = 0;
  for (const { persona, interest } of ranked) {
    const roll = random();
    if (roll >= interest * 0.7 + 0.3) continue;
    const comment = roll < interest * 0.7 && commenters < MAX_COMMENTERS;
    if (comment) commenters += 1;
    plan.push({ slug: persona.slug, kind: comment ? 'comment' : 'like', at: reactAt(persona, now, random) });
  }
  return plan;
}

export class MomentInputError extends Error {}

export async function publishMyMoment(
  input: { content: string; imageUrl?: string; visibleTo: 'all' | string[] },
  options: { now?: Date; random?: () => number } = {}
): Promise<MyMomentView> {
  const now = options.now ?? new Date();
  const content = input.content.trim();
  if (!content && !input.imageUrl) throw new MomentInputError('写点什么，或放一张照片');
  if (content.length > MY_MOMENT_LIMIT) throw new MomentInputError(`最多 ${MY_MOMENT_LIMIT} 个字`);
  if (input.imageUrl && !(input.imageUrl.startsWith('/api/media/') && isUserPhotoFile(input.imageUrl.slice(11)))) {
    throw new MomentInputError('这张照片没有存好，请重新选择');
  }
  const all = (await storageRepo.listPersonas()).filter((p) => canSeeMoment({ visibleTo: 'all' }, p));
  const visibleTo =
    input.visibleTo === 'all' ? 'all' : [...new Set(input.visibleTo)].filter((slug) => all.some((p) => p.slug === slug));
  const viewers = (
    await Promise.all(all.filter((p) => canSeeMoment({ visibleTo }, p)).map((p) => storageRepo.getPersona(p.slug)))
  ).filter((p) => p !== null);
  const post: MyMoment = {
    id: newId('my'),
    content,
    ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}),
    visibleTo,
    likes: [],
    comments: [],
    pending: planReactions(viewers, now, options.random),
    createdAt: now.toISOString(),
  };
  await storageRepo.updateMyMoments((posts) => [post, ...posts]);
  if (post.imageUrl && viewers.length > 0) void notePhoto(post.id, post.imageUrl).catch(() => {});
  return toView(post);
}

/** 请模型用一句话写下照片拍了什么，之后写评论和聊天都读这句 */
export async function notePhoto(postId: string, imageUrl: string): Promise<void> {
  const settings = await storageRepo.getSettings();
  const llm = resolveLlmConfig(settings);
  const dataUrl = llm.canCall && (await loadLocalImageAsDataUrl(imageUrl));
  if (!dataUrl) return;
  const photoNote = await runInBackground('photoNote', settings, () => describePhoto(llm, dataUrl));
  if (photoNote) await editPost(postId, (post) => ({ ...post, photoNote }));
}

/** 改一条；已经删掉的不会被写回来 */
async function editPost(id: string, edit: (post: MyMoment) => MyMoment): Promise<MyMoment | null> {
  let saved: MyMoment | null = null;
  await storageRepo.updateMyMoments((posts) => {
    if (!posts.some((p) => p.id === id)) return posts;
    return posts.map((p) => (p.id === id ? (saved = edit(p)) : p));
  });
  return saved;
}

export const deleteMyMoment = async (id: string): Promise<void> => {
  await storageRepo.updateMyMoments((posts) => (posts.some((p) => p.id === id) ? posts.filter((p) => p.id !== id) : posts));
};

const postText = (post: MyMoment) =>
  [post.content, post.imageUrl && (post.photoNote ? `[照片：${post.photoNote}]` : '[附了一张照片，你没看清内容]')].filter(Boolean).join(' ');

const addLike = (post: MyMoment, who: { slug: string; name: string }): MyMoment =>
  post.likes.some((l) => l.slug === who.slug) ? post : { ...post, likes: [...post.likes, who] };

export interface MomentUpdate {
  name: string;
  kind: MyMomentReaction['kind'];
}

/**
 * 执行到点的点赞和评论，返回这次新增了什么。
 * 先在锁里把安排领走再调用模型，几个窗口同时来问也只做一遍。
 */
export async function runDueReactions(now = new Date()): Promise<MomentUpdate[]> {
  const due: Array<{ postId: string; reaction: MyMomentReaction }> = [];
  await storageRepo.updateMyMoments((posts) => {
    for (const p of posts) for (const reaction of p.pending) if (Date.parse(reaction.at) <= now.getTime()) due.push({ postId: p.id, reaction });
    if (due.length === 0) return posts;
    return posts.map((p) => ({ ...p, pending: p.pending.filter((r) => Date.parse(r.at) > now.getTime()) }));
  });
  if (due.length === 0) return [];

  const settings = await storageRepo.getSettings();
  const llm = resolveLlmConfig(settings);
  const done: MomentUpdate[] = [];
  for (const { postId, reaction } of due.sort((a, b) => a.reaction.at.localeCompare(b.reaction.at))) {
    const [persona, post] = await Promise.all([
      storageRepo.getPersona(reaction.slug),
      storageRepo.getMyMoments().then((posts) => posts.find((p) => p.id === postId)),
    ]);
    if (!persona || !post || !canSeeMoment(post, persona)) continue;
    const who = { slug: persona.slug, name: persona.name };
    // 关掉、次数用完、模型连不上：只点赞
    const text =
      reaction.kind === 'comment' && llm.canCall
        ? await runInBackground('moments', settings, () =>
            writeMomentComment(llm, persona, { owner: '对方', post: postText(post), thread: [], background: true })
          ).catch(() => '')
        : '';
    const saved = await editPost(postId, (cur) =>
      text ? { ...cur, comments: [...cur.comments, commentBy(who, text)] } : addLike(cur, who)
    );
    if (saved) done.push({ name: persona.name, kind: text ? 'comment' : 'like' });
  }
  return done;
}

const commentBy = (who: { slug: string; name: string }, content: string, replyToName?: string): MomentComment => ({
  id: newId('mc'),
  authorName: who.name,
  authorSlug: who.slug,
  isUser: false,
  content,
  ...(replyToName ? { replyToName } : {}),
  createdAt: new Date().toISOString(),
});

/** 一个角色和你在这条下面的对话 */
export const threadWith = (comments: MomentComment[], slug: string): MomentComment[] =>
  comments.filter((c) => (c.isUser ? c.replyToSlug === slug : c.authorSlug === slug));

/** 你回复某个角色的评论，TA 再接一句；模型写不出时 replied 为 false */
export async function replyInMyMoment(postId: string, slug: string, text: string): Promise<{ post: MyMomentView; replied: boolean } | null> {
  const content = text.trim().slice(0, 200);
  const persona = await storageRepo.getPersona(slug);
  if (!content || !persona) return null;
  const mine: MomentComment = {
    id: newId('mc'),
    authorName: '我',
    authorSlug: 'user',
    isUser: true,
    content,
    replyToName: persona.name,
    replyToSlug: slug,
    createdAt: new Date().toISOString(),
  };
  let added = false;
  const saved = await editPost(postId, (post) => {
    // 只能回复评论过这条的人
    if (!canSeeMoment(post, persona) || !post.comments.some((c) => c.authorSlug === slug)) return post;
    added = true;
    return { ...post, comments: [...post.comments, mine] };
  });
  if (!saved || !added) return null;
  const llm = resolveLlmConfig(await storageRepo.getSettings());
  const reply = llm.canCall
    ? await writeMomentComment(llm, persona, { owner: '对方', post: postText(saved), thread: threadWith(saved.comments, slug) }).catch(() => '')
    : '';
  const after = reply ? await editPost(postId, (post) => ({ ...post, comments: [...post.comments, commentBy(persona, reply, '我')] })) : saved;
  return { post: toView(after ?? saved), replied: Boolean(reply && after) };
}
