/** 没发出去的输入内容：按聊天分别存在本机浏览器里，切走、刷新都不丢 */
const DRAFTS_KEY = 'personabot-drafts';
const MAX_DRAFTS = 50;
const MAX_DRAFT_LENGTH = 20_000;

export type DraftMap = Record<string, string>;

/** 群聊挂在主 bot 下，必须用自己的 key，否则会和主 bot 的草稿混在一起 */
export function draftKey(target: { slug: string; groupId?: string | null }): string {
  return target.groupId ? `group:${target.groupId}` : target.slug;
}

function getStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readDrafts(storage: Pick<Storage, 'getItem'> | null = getStorage()): DraftMap {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(DRAFTS_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== ''
      )
    );
  } catch {
    return {};
  }
}

/** 只改这一个聊天的草稿：开着多个标签页时不会互相覆盖。空内容等于删除 */
export function writeDraft(
  key: string,
  text: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = getStorage()
): void {
  if (!storage) return;
  const drafts = readDrafts(storage);
  delete drafts[key];
  const entries = Object.entries(drafts);
  if (text.trim()) entries.push([key, text.slice(0, MAX_DRAFT_LENGTH)]);
  try {
    storage.setItem(DRAFTS_KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_DRAFTS))));
  } catch {
    // 存储已满或被浏览器禁用：草稿仍留在当前页面里
  }
}
