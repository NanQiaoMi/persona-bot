import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

export type ChatTarget = { slug: string } | { groupId: string };

/** 改一条已经存下的消息（归档的也行）；聊天或消息不存在时返回 null */
export async function editStoredMessage(
  target: ChatTarget,
  ref: { id: string; at?: string },
  mutate: (m: ConversationMessage) => ConversationMessage
): Promise<ConversationMessage | null> {
  const isGroup = 'groupId' in target;
  const exists = isGroup ? await storageRepo.getGroup(target.groupId) : await storageRepo.getPersona(target.slug);
  if (!exists) return null;
  const find = (id: string) =>
    isGroup ? storageRepo.findGroupMessage(target.groupId, id) : storageRepo.findConversationMessage(target.slug, id);
  let id = (await find(ref.id))?.id;
  if (!id && ref.at) {
    // 你刚发出的那句，页面上的 id 与存下的不同：按时间对，只认你自己说的话
    const all = isGroup
      ? await storageRepo.getFullGroupConversation(target.groupId)
      : await storageRepo.getFullConversation(target.slug);
    id = all.findLast((m) => m.role === 'user' && m.timestamp === ref.at)?.id;
  }
  if (!id) return null;
  return isGroup
    ? storageRepo.updateGroupMessage(target.groupId, id, mutate)
    : storageRepo.updateConversationMessage(target.slug, id, mutate);
}
