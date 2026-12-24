import { NextResponse } from 'next/server';
import { runDueDates } from '@/lib/proactive/date-service';

export const dynamic = 'force-dynamic';

/** 页面开着时每半分钟来问一次：有没有到点的提醒、今天的生日。出错时返回空列表，不会 500 */
export async function POST() {
  try {
    return NextResponse.json({ success: true, sent: await runDueDates() });
  } catch (error) {
    console.error('Due dates error:', error);
    return NextResponse.json({ success: true, sent: [] });
  }
}
