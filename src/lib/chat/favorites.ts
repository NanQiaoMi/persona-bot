import { historyHit, type HistoryHit } from '@/lib/chat/history-query';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';

export type FavoriteTarget = { slug: string } | { groupId: string };

export interface FavoriteItem extends HistoryHit {
  target: FavoriteTarget;
  /** 来自和谁的聊天 / 哪个群 */
  chatTitle: string;
  favoritedAt: string;
}

/**
 * 收藏记在消息自己身上，不另存一份清单：清空聊天时一起收起、恢复后还在，
 * 归档的旧消息也能收藏，备份与恢复不用单独处理。
 */
export async function setFavorite(
  target: FavoriteTarget,
  ref: { id: string; at?: string },
  on: boolean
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
  const mutate = (m: ConversationMessage): ConversationMessage => {
    const { favoritedAt, ...rest } = m;
    return on ? { ...rest, favoritedAt: favoritedAt ?? new Date().toISOString() } : rest;
  };
  return isGroup
    ? storageRepo.updateGroupMessage(target.groupId, id, mutate)
    : storageRepo.updateConversationMessage(target.slug, id, mutate);
}

export async function listFavorites(): Promise<FavoriteItem[]> {
  const pick = (all: ConversationMessage[], target: FavoriteTarget, title: string): FavoriteItem[] =>
    all.flatMap((m) =>
      m.favoritedAt ? [{ ...historyHit(m, title), target, chatTitle: title, favoritedAt: m.favoritedAt }] : []
    );
  const items: FavoriteItem[] = [];
  // 逐个读，避免一次把所有聊天都放进内存
  for (const p of await storageRepo.listPersonas()) {
    items.push(...pick(await storageRepo.getFullConversation(p.slug), { slug: p.slug }, p.name));
  }
  for (const g of await storageRepo.listGroups()) {
    items.push(...pick(await storageRepo.getFullGroupConversation(g.id), { groupId: g.id }, g.name));
  }
  return items.sort((a, b) => b.favoritedAt.localeCompare(a.favoritedAt));
}
