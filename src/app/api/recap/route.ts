import { NextResponse } from 'next/server';
import { isMonth } from '@/lib/chat/recap';
import { validTimeZone } from '@/lib/chat/time-zone';
import { getRecap, RecapError, writeRecapNote } from '@/lib/persona/recap-note';

export const dynamic = 'force-dynamic';

function failure(error: unknown) {
  if (error instanceof RecapError) return NextResponse.json({ success: false, error: error.message }, { status: error.status });
  console.error('Recap error:', error);
  return NextResponse.json({ success: false, error: '没加载出来，请再试一次' }, { status: 500 });
}

/** 某个月的相处回顾，只做本机统计：?slug=&month=2026-12（不给就看最近聊过的那个月）&tz=页面的时区 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const month = searchParams.get('month');
    const view = await getRecap(searchParams.get('slug') ?? '', isMonth(month) ? month : undefined, validTimeZone(searchParams.get('tz')));
    return NextResponse.json({ success: true, ...view }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return failure(error);
  }
}

/** { slug, month, tz }：请 TA 写一句总结，会调用一次模型；重写会换掉原来那句 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as { slug?: unknown; month?: unknown; tz?: unknown } | null;
    if (typeof body?.slug !== 'string' || !isMonth(body.month)) {
      return NextResponse.json({ success: false, error: '请求内容不正确' }, { status: 400 });
    }
    return NextResponse.json({ success: true, note: await writeRecapNote(body.slug, body.month, validTimeZone(body.tz)) });
  } catch (error) {
    return failure(error);
  }
}
