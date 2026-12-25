import { NextResponse } from 'next/server';
import { deleteMyMoment, listMyMoments, MomentInputError, publishMyMoment, replyInMyMoment } from '@/lib/persona/my-moments';

export const dynamic = 'force-dynamic';

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });

/** 你发的朋友圈，新的在前 */
export async function GET() {
  try {
    return NextResponse.json({ success: true, posts: await listMyMoments() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('List my moments error:', error);
    return fail('读取失败', 500);
  }
}

/**
 * { action: 'publish', content, imageUrl?, visibleTo: 'all' | 角色编号[] }
 * { action: 'reply', id, slug, content }：回复某个角色的评论
 * { action: 'delete', id }
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    if (body?.action === 'publish') {
      const { visibleTo } = body;
      // 可见范围不明确时不发：宁可报错，也不能默认给所有人看
      if (visibleTo !== 'all' && !(Array.isArray(visibleTo) && visibleTo.every((s) => typeof s === 'string'))) {
        return fail('请选择谁可以看', 400);
      }
      const post = await publishMyMoment({ content: text(body.content), imageUrl: text(body.imageUrl) || undefined, visibleTo });
      return NextResponse.json({ success: true, post });
    }
    if (body?.action === 'reply') {
      const result = await replyInMyMoment(text(body.id), text(body.slug), text(body.content));
      return result ? NextResponse.json({ success: true, ...result }) : fail('这条评论回复不了，可能已经删掉了', 400);
    }
    if (body?.action === 'delete') {
      await deleteMyMoment(text(body.id));
      return NextResponse.json({ success: true });
    }
    return fail('请求参数不完整', 400);
  } catch (error) {
    if (error instanceof MomentInputError) return fail(error.message, 400);
    console.error('My moments error:', error);
    return fail('没有成功，请再试一次', 500);
  }
}
