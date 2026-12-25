import { NextResponse } from 'next/server';
import { listFavorites, setFavorite } from '@/lib/chat/favorites';

export const dynamic = 'force-dynamic';

/** 所有聊天里的收藏，最近收藏的在前 */
export async function GET() {
  try {
    return NextResponse.json(
      { success: true, items: await listFavorites() },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('List favorites error:', error);
    return NextResponse.json({ success: false, error: '读取收藏失败' }, { status: 500 });
  }
}

/** 收藏 / 取消收藏一条消息：{ slug | groupId, id, at?, on } */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 128) : '');
    const slug = text(body?.slug);
    const groupId = text(body?.groupId);
    const id = text(body?.id);
    if (!id || typeof body?.on !== 'boolean' || Boolean(slug) === Boolean(groupId)) {
      return NextResponse.json({ success: false, error: '请求参数不完整' }, { status: 400 });
    }
    const message = await setFavorite(groupId ? { groupId } : { slug }, { id, at: text(body.at) }, body.on);
    if (!message) return NextResponse.json({ success: false, error: '找不到这条消息' }, { status: 404 });
    return NextResponse.json({ success: true, id: message.id, favoritedAt: message.favoritedAt ?? null });
  } catch (error) {
    console.error('Set favorite error:', error);
    return NextResponse.json({ success: false, error: '收藏失败' }, { status: 500 });
  }
}
