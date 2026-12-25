import { NextResponse } from 'next/server';
import { BodyTooLargeError, readBytesWithLimit } from '@/lib/http/body-limit';
import { saveUserPhoto } from '@/lib/media/user-photo';

export const dynamic = 'force-dynamic';

/** 网页端已经缩小过，正常不到 1MB */
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

/** 存下你要发的照片，返回地址。请求体就是图片本身 */
export async function POST(request: Request) {
  try {
    const imageUrl = await saveUserPhoto(Buffer.from(await readBytesWithLimit(request, MAX_PHOTO_BYTES)));
    if (!imageUrl) {
      return NextResponse.json({ success: false, error: '只支持 JPG、PNG 和 WebP 图片' }, { status: 400 });
    }
    return NextResponse.json({ success: true, imageUrl });
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json({ success: false, error: '照片太大，没能存下' }, { status: 413 });
    }
    console.error('Save photo error:', error);
    const full = (error as NodeJS.ErrnoException)?.code === 'ENOSPC';
    return NextResponse.json({ success: false, error: full ? '磁盘空间不足，照片没存上' : '照片没存上，请再试一次' }, { status: 500 });
  }
}
