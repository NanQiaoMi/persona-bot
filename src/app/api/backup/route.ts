import { Readable } from 'stream';
import { NextResponse } from 'next/server';
import { createBackupStream } from '@/lib/backup/backup';

export const dynamic = 'force-dynamic';

/** 下载整体备份；media=1 时连图片一起。只生成下载文件，不经过任何外部服务 */
export async function GET(request: Request) {
  const includeMedia = new URL(request.url).searchParams.get('media') === '1';
  const now = new Date();
  const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('');
  const body = Readable.toWeb(createBackupStream(includeMedia)) as ReadableStream<Uint8Array>;
  return new NextResponse(body, {
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Disposition': `attachment; filename="personabot-backup-${stamp}.tar.gz"`,
      'Cache-Control': 'no-store',
    },
  });
}
