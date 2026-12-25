import { canSeeMoment, threadWith } from '@/lib/persona/my-moments';
import { storageRepo } from '@/lib/storage/repository';
import type { MomentComment } from '@/lib/storage/types';

const RECENT_MS = 14 * 24 * 60 * 60 * 1000;
const clip = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};
const lines = (thread: MomentComment[]) => thread.slice(-4).map((c) => `    ${c.isUser ? '对方' : '你'}：${clip(c.content, 60)}`);

/**
 * 单聊里接得上朋友圈：对方最近发给你看的动态，以及你们在评论区说过的话。
 * 只给角色自己的单聊用；每次现读，删掉的、看不到的都不会出现。
 */
export async function buildMomentTalkDirective(slug: string, now = new Date()): Promise<string> {
  const recent = (iso: string) => now.getTime() - Date.parse(iso) <= RECENT_MS;
  const [mine, theirs] = await Promise.all([storageRepo.getMyMoments(), storageRepo.getMoments(slug)]);
  const out: string[] = [];

  for (const p of mine.filter((m) => canSeeMoment(m, { slug }) && recent(m.createdAt)).slice(0, 3)) {
    const day = new Date(p.createdAt);
    const photo = p.imageUrl ? (p.photoNote ? `[照片：${clip(p.photoNote, 60)}]` : '[附了一张照片]') : '';
    const liked = p.likes.some((l) => l.slug === slug) ? '，你点了赞' : '';
    out.push(`- 对方 ${day.getMonth() + 1}月${day.getDate()}日发的朋友圈：「${clip(p.content, 120)}${photo}」${liked}`);
    out.push(...lines(threadWith(p.comments, slug)));
  }

  const talked = theirs
    .map((p) => ({ p, last: p.comments.findLast((c) => c.isUser) }))
    .filter((x) => x.last && recent(x.last.createdAt))
    .sort((a, b) => b.last!.createdAt.localeCompare(a.last!.createdAt))
    .slice(0, 2);
  for (const { p } of talked) {
    out.push(`- 你发的朋友圈「${clip(p.content, 60)}」，你们在评论区聊过：`);
    out.push(...lines(p.comments.filter((c) => c.isUser || c.authorSlug === slug)));
  }
  if (out.length === 0) return '';
  return [
    '## 朋友圈里的往来',
    ...out,
    '- 对方说起时自然接上，不要主动复述，也别把内容说错。',
  ].join('\n');
}
