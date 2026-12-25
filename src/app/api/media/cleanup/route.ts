import { NextResponse } from 'next/server';
import { BodyTooLargeError, InvalidJsonBodyError, readJsonWithLimit } from '@/lib/http/body-limit';
import { getMediaUsage, restoreMedia, restoreOriginals, trashMedia } from '@/lib/media/media-cleanup';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 1024 * 1024;

export async function GET() {
  try {
    return NextResponse.json({ success: true, usage: await getMediaUsage() });
  } catch (error) {
    console.error('Media usage error:', error);
    return NextResponse.json({ success: false, error: '统计图片占用失败，没有改动任何文件' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJsonWithLimit<{ action?: unknown; names?: unknown }>(request, MAX_BODY_BYTES);
    const names = body?.names;
    if (!Array.isArray(names) || !names.every((n): n is string => typeof n === 'string')) {
      return NextResponse.json({ success: false, error: '缺少文件列表' }, { status: 400 });
    }
    const actions = new Map([['trash', trashMedia], ['restore', restoreMedia], ['restore-originals', restoreOriginals]]);
    const act = actions.get(String(body?.action));
    if (!act) {
      return NextResponse.json({ success: false, error: '不支持的操作' }, { status: 400 });
    }
    const done = await act(names);
    return NextResponse.json({ success: true, done, usage: await getMediaUsage() });
  } catch (error) {
    if (error instanceof BodyTooLargeError || error instanceof InvalidJsonBodyError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error('Media cleanup error:', error);
    return NextResponse.json({ success: false, error: '清理失败，请稍后重试' }, { status: 500 });
  }
}
