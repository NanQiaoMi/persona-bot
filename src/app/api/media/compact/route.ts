import { NextResponse } from 'next/server';
import { BodyTooLargeError, InvalidJsonBodyError, readJsonWithLimit } from '@/lib/http/body-limit';
import { compactBatch, estimateCompaction } from '@/lib/media/compact-media';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json({ success: true, estimate: await estimateCompaction() });
  } catch (error) {
    console.error('Media compact estimate error:', error);
    return NextResponse.json({ success: false, error: '估算失败，没有改动任何文件' }, { status: 500 });
  }
}

/** 压缩一批；页面拿着返回的 next 再要下一批，关掉页面就停在这里 */
export async function POST(request: Request) {
  try {
    const body = await readJsonWithLimit<{ after?: unknown }>(request, 10 * 1024);
    if (typeof body?.after !== 'string') {
      return NextResponse.json({ success: false, error: '缺少开始位置' }, { status: 400 });
    }
    return NextResponse.json({ success: true, batch: await compactBatch(body.after) });
  } catch (error) {
    if (error instanceof BodyTooLargeError || error instanceof InvalidJsonBodyError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error('Media compact error:', error);
    const full = (error as NodeJS.ErrnoException)?.code === 'ENOSPC';
    return NextResponse.json(
      { success: false, error: full ? '磁盘空间不够，已停下。没处理的图保持原样' : '压缩中断，没处理的图保持原样，可以再点一次接着做' },
      { status: 500 }
    );
  }
}
