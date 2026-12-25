import { NextResponse } from 'next/server';
import { runDueReactions } from '@/lib/persona/my-moments';

export const dynamic = 'force-dynamic';

/** 页面开着时每分钟来问一次：有没有到点的点赞和评论。出错时返回空列表，不会 500 */
export async function POST() {
  try {
    return NextResponse.json({ success: true, updates: await runDueReactions() });
  } catch (error) {
    console.error('Moment reactions error:', error);
    return NextResponse.json({ success: true, updates: [] });
  }
}
