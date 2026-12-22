import { NextResponse } from 'next/server';
import { inflightKey, stopInflight } from '@/lib/chat/inflight';

export const dynamic = 'force-dynamic';

/** 点「停止」：真正中止这个单聊 / 群聊正在生成的一轮（只断开连接不会停止） */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    slug?: unknown;
    groupId?: unknown;
  } | null;
  const key = inflightKey({
    slug: typeof body?.slug === 'string' ? body.slug.trim() : undefined,
    groupId: typeof body?.groupId === 'string' ? body.groupId.trim() : undefined,
  });
  if (!key) {
    return NextResponse.json({ success: false, error: '缺少 slug 或 groupId' }, { status: 400 });
  }
  return NextResponse.json({ success: true, stopped: await stopInflight(key) });
}
