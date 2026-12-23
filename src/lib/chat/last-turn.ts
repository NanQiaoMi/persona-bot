import type { ConversationMessage } from '@/lib/storage/types';

/** 最后一轮里可以重新生成的回复（取有文字的最后一条）；TA 自己主动发来的不是对你这句话的回复，不算 */
export function regenerableReplyId(messages: ConversationMessage[]): string | null {
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  if (lastUser === -1) return null;
  return messages.slice(lastUser + 1).findLast((m) => !m.proactive && m.content?.trim())?.id ?? null;
}
