import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

/** 按 ?slug= 或 ?groupId= 取完整聊天；聊天不存在时返回 null */
export async function loadHistory(
  params: URLSearchParams
): Promise<{ title: string; messages: ConversationMessage[] } | null> {
  const groupId = params.get('groupId')?.trim();
  if (groupId) {
    const group = await storageRepo.getGroup(groupId);
    return group && { title: group.name, messages: await storageRepo.getFullGroupConversation(group.id) };
  }
  const slug = params.get('slug')?.trim();
  const persona = slug ? await storageRepo.getPersona(slug) : null;
  return persona && { title: persona.name, messages: await storageRepo.getFullConversation(persona.slug) };
}
