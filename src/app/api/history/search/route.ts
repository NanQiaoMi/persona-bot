import { NextResponse } from 'next/server';
import { searchHistory } from '@/lib/chat/history-query';
import { loadHistory } from '@/lib/chat/history-source';

export const dynamic = 'force-dynamic';

function timeParam(value: string | null): number | undefined {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? undefined : ms;
}

/** 在一个聊天的完整记录里搜索：q 关键词，from / to 时间范围（ISO），photos=1 只看照片 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const history = await loadHistory(searchParams);
    if (!history) return NextResponse.json({ success: false, error: '聊天不存在' }, { status: 404 });
    const result = searchHistory(history.messages, {
      query: (searchParams.get('q') || '').slice(0, 200),
      from: timeParam(searchParams.get('from')),
      to: timeParam(searchParams.get('to')),
      photosOnly: searchParams.get('photos') === '1',
      title: history.title,
    });
    return NextResponse.json({ success: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Search history error:', error);
    return NextResponse.json({ success: false, error: '搜索失败' }, { status: 500 });
  }
}
