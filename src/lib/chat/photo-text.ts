import type { ConversationMessage } from '@/lib/storage/types';

/** 照片描述最长多少字 */
export const PHOTO_NOTE_LIMIT = 100;

/** 整理成一行；方括号留给「[照片：…]」这个记号用 */
export const tidyPhotoNote = (text: string): string =>
  text.replace(/\s+/g, ' ').replace(/\[/g, '（').replace(/\]/g, '）').trim().slice(0, PHOTO_NOTE_LIMIT);

/** 消息正文，照片带上那句描述；没有描述时就是原来的正文 */
export function photoText(m: Pick<ConversationMessage, 'content' | 'imageUrl' | 'photoNote'>): string {
  if (!m.imageUrl || !m.photoNote) return m.content;
  const said = (m.content || '').trim();
  return `[照片：${m.photoNote}]${said && said !== '[图片]' ? ` ${said}` : ''}`;
}
