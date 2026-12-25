import { editStoredMessage, type ChatTarget } from '@/lib/chat/edit-message';
import { PHOTO_NOTE_LIMIT, tidyPhotoNote } from '@/lib/chat/photo-text';
import { chatCompletion, resolveLlmConfig, type LlmConfig } from '@/lib/llm/client';
import { loadLocalImageAsDataUrl } from '@/lib/persona/appearance-evolution';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';
import { runInBackground } from '@/lib/usage/usage-log';

/**
 * 记住你发的照片：回复之后请模型看一眼，用一句话写下拍了什么，存在那条消息上（photoNote）。
 * 之后的上下文、摘要、往事检索和聊天搜索都读这句话，不用再把旧照片发给模型。
 */

/** 模型看不到图时的各种说法：宁可不记，也不存一句假的 */
const CANNOT_SEE =
  /看不[到见]|^(我)?看不清|(无法|没法|不能|没能)(直接)?(查看|看到|看见|识别|访问|打开|读取|处理|分析|描述)|没有?(收到|附上|提供)|没有?(看到|看见).{0,6}[图照]|未(收到|提供|看到)|请.{0,6}(上传|提供|发送|重新)|抱歉|对不起|语言模型|\b(sorry|unable|cannot|can['’]?t)\b/i;

/** 整理模型的回答；看不到图、答非所问时返回空 */
export function parsePhotoNote(raw: string): string {
  const text = tidyPhotoNote(
    raw
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .trim()
      .replace(/^(照片|图片|描述)(内容|描述)?[:：]\s*/, '')
      .replace(/^["'「『“]+|["'」』”]+$/g, '')
  );
  return text.length < 4 || CANNOT_SEE.test(text) ? '' : text;
}

export async function describePhoto(llm: LlmConfig, dataUrl: string): Promise<string> {
  const raw = await chatCompletion(
    llm,
    [
      { role: 'system', content: '你给聊天里的照片写一句备忘，方便以后想起拍的是什么。只写画面里看得见的，不猜、不评论。' },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `用一句 15~60 字的中文写下这张照片里有什么：主体、颜色、场景，有清楚的文字就写上。不要猜人物是谁，不要前缀和引号。没有收到照片或看不清时，只回复「看不到」。`,
          },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
    { purpose: 'photoNote', background: true, temperature: 0.2, timeoutMs: 30_000 }
  );
  return parsePhotoNote(raw);
}

/** 给这一轮发的照片补上描述。已经写过、被你改过或删掉（空字符串）的都不动；失败就不记，不重试 */
export async function rememberPhotos(target: ChatTarget, urls: string[], modelId?: string): Promise<void> {
  const settings = await storageRepo.getSettings();
  const llm = resolveLlmConfig(settings, { model: modelId });
  for (const url of new Set(urls)) {
    const recent =
      'groupId' in target
        ? await storageRepo.getGroupConversation(target.groupId, 0)
        : await storageRepo.getConversation(target.slug, 0);
    const same = recent.filter((m) => m.role === 'user' && m.imageUrl === url);
    const todo = same.filter((m) => m.photoNote === undefined);
    if (todo.length === 0) continue;
    // 同一张又发了一遍：用上次那句，不再调用
    let note = same.findLast((m) => m.photoNote)?.photoNote;
    if (!note && llm.canCall) {
      const dataUrl = await loadLocalImageAsDataUrl(url);
      if (dataUrl) note = await runInBackground('photoNote', settings, () => describePhoto(llm, dataUrl)).catch(() => undefined);
    }
    if (!note) continue;
    const photoNote = note;
    for (const m of todo) {
      await editStoredMessage(target, { id: m.id }, (cur) => (cur.photoNote === undefined ? { ...cur, photoNote } : cur));
    }
  }
}

/** 你自己改这句描述；清空后不会再自动写 */
export async function setPhotoNote(
  target: ChatTarget,
  ref: { id: string; at?: string },
  text: string
): Promise<ConversationMessage | null> {
  const photoNote = tidyPhotoNote(text.slice(0, PHOTO_NOTE_LIMIT * 2));
  const saved = await editStoredMessage(target, ref, (m) => (m.role === 'user' && m.imageUrl ? { ...m, photoNote } : m));
  return saved?.role === 'user' && saved.imageUrl ? saved : null;
}
