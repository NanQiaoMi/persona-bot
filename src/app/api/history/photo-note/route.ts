import { NextResponse } from 'next/server';
import { PHOTO_NOTE_LIMIT } from '@/lib/chat/photo-text';
import { setPhotoNote } from '@/lib/media/photo-note';

export const dynamic = 'force-dynamic';

/** 改或删一张照片的描述：{ slug | groupId, id, at?, note }，note 为空即删除 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 128) : '');
    const slug = text(body?.slug);
    const groupId = text(body?.groupId);
    const id = text(body?.id);
    const note = body?.note;
    if (!id || typeof note !== 'string' || Boolean(slug) === Boolean(groupId)) {
      return NextResponse.json({ success: false, error: '请求参数不完整' }, { status: 400 });
    }
    if (note.trim().length > PHOTO_NOTE_LIMIT) {
      return NextResponse.json({ success: false, error: `最多 ${PHOTO_NOTE_LIMIT} 个字` }, { status: 400 });
    }
    const message = await setPhotoNote(groupId ? { groupId } : { slug }, { id, at: text(body?.at) }, note);
    if (!message) return NextResponse.json({ success: false, error: '找不到这张照片' }, { status: 404 });
    return NextResponse.json({ success: true, id: message.id, photoNote: message.photoNote ?? '' });
  } catch (error) {
    console.error('Set photo note error:', error);
    return NextResponse.json({ success: false, error: '保存失败' }, { status: 500 });
  }
}
