import { NextResponse } from 'next/server';
import { USAGE_RETENTION_DAYS } from '@/lib/usage/types';
import { readUsage } from '@/lib/usage/usage-log';

export const dynamic = 'force-dynamic';

/** 最近 days 天的用量合计 */
export async function GET(request: Request) {
  const days = Number(new URL(request.url).searchParams.get('days') ?? 7);
  if (!Number.isInteger(days) || days < 1 || days > USAGE_RETENTION_DAYS) {
    return NextResponse.json({ success: false, error: '天数不正确' }, { status: 400 });
  }
  try {
    return NextResponse.json({ success: true, rows: await readUsage(days) });
  } catch (error) {
    console.error('Read usage error:', error);
    return NextResponse.json({ success: false, error: '没读出来' }, { status: 500 });
  }
}
