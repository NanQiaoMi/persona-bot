/**
 * 主动消息带图：决定这次允许发什么图，以及把模型给的图片描述变成「生成中」的卡片。
 * 卡片存进消息后由 enqueueNewMediaCards 在服务端开始生成，和平时聊天发图走同一条路。
 */
import type { MediaCard, RuntimeSettings } from '@/lib/storage/types';

/** 跟随设置里的「自动发照片 / 表情包」开关 */
export function proactiveMediaAllowance(settings: RuntimeSettings): { photo: boolean; sticker: boolean } {
  return {
    photo: settings.enableAutoPhoto !== false,
    sticker: settings.enableAutoSticker !== false,
  };
}

/** 有模型可调时标成「生成中」并记下生图模型；离线时不带图 */
export function toPendingMediaCards(
  cards: MediaCard[],
  settings: RuntimeSettings,
  canCallUpstream: boolean
): MediaCard[] | undefined {
  if (!canCallUpstream || cards.length === 0) return undefined;
  const imageModel = settings.imageModel || process.env.IMAGE_MODEL || 'gpt-image-2.6';
  return cards.map((c) => ({ ...c, status: 'generating' as const, model: imageModel }));
}
