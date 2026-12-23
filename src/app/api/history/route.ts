import { NextResponse } from 'next/server';
import { locateMessage, pageAfter, pageAround, pageBefore } from '@/lib/chat/history-query';
import { loadHistory } from '@/lib/chat/history-source';

export const dynamic = 'force-dynamic';

const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;

/**
 * 翻聊天记录：before / after / around 三选一，值是消息 id；at 是这条消息的时间，id 对不上时兜底。
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const mode = (['before', 'after', 'around'] as const).find((k) => searchParams.get(k));
    if (!mode) {
      return NextResponse.json({ success: false, error: '缺少 before / after / around' }, { status: 400 });
    }
    const history = await loadHistory(searchParams);
    if (!history) return NextResponse.json({ success: false, error: '聊天不存在' }, { status: 404 });

    const index = locateMessage(history.messages, searchParams.get(mode)!, searchParams.get('at'));
    if (index === -1) return NextResponse.json({ success: false, error: '找不到这条消息' }, { status: 404 });
    const wanted = Number.parseInt(searchParams.get('limit') || '', 10);
    const limit = Number.isFinite(wanted) ? Math.min(PAGE_MAX, Math.max(1, wanted)) : PAGE_DEFAULT;
    const page = { before: pageBefore, after: pageAfter, around: pageAround }[mode](history.messages, index, limit);
    return NextResponse.json({ success: true, ...page }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Load history error:', error);
    return NextResponse.json({ success: false, error: '读取聊天记录失败' }, { status: 500 });
  }
}
