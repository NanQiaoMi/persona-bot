import type { ConversationMessage } from '@/lib/storage/types';

/** 可以改了重发的那句：你说的最后一句。发图时自动补的占位文字不算，没法改 */
export function editableUserId(messages: ConversationMessage[]): string | null {
  const last = messages.findLast((m) => m.role === 'user');
  return last && last.content.trim() && !/^\[[^\]]*图片\]$/.test(last.content.trim()) ? last.id : null;
}

/** 是对你这句话的回复：TA 自己主动发来的、群友自己聊起来的都不算 */
export const isReplyToYou = (m: ConversationMessage) => m.role === 'assistant' && !m.proactive && !m.ambient;

/** 群聊这一轮里建了新角色：重来会再建一个，不能重新生成或改了重发 */
export function lastTurnCreatedBot(messages: ConversationMessage[]): boolean {
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  return lastUser !== -1 && messages.slice(lastUser + 1).some((m) => m.botCreated);
}

/** 最后一轮里有没有收藏过的回复：重新生成或改了重发会把它换掉 */
export function lastTurnHasFavorite(messages: ConversationMessage[]): boolean {
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  return messages.slice(lastUser + 1).some((m) => isReplyToYou(m) && m.favoritedAt);
}

/** 最后一轮里可以重新生成的回复（取有文字的最后一条）；主动消息、群友闲聊和灰色提示不算 */
export function regenerableReplyId(messages: ConversationMessage[]): string | null {
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  if (lastUser === -1) return null;
  return messages.slice(lastUser + 1).findLast((m) => isReplyToYou(m) && !m.systemTip && m.content?.trim())?.id ?? null;
}
