/** 「修改后重发」改到一半的字：每个聊天记一份，存在本机浏览器里，TA 发来消息、切走、刷新都不丢 */
const EDIT_DRAFTS_KEY = 'personabot-edit-drafts';
const MAX_EDIT_DRAFTS = 20;

/** at 是原话的发送时间：消息 id 会从临时的换成服务端的，时间不变 */
export interface EditDraft {
  at: string;
  text: string;
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem'>;

function getStorage(): DraftStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readEditDrafts(storage: DraftStorage | null = getStorage()): Record<string, EditDraft> {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(EDIT_DRAFTS_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, EditDraft] =>
          typeof entry[1]?.at === 'string' && typeof entry[1]?.text === 'string'
      )
    );
  } catch {
    return {};
  }
}

/** 只改这一个聊天的；传 null 等于删除 */
export function writeEditDraft(
  channel: string,
  draft: EditDraft | null,
  storage: DraftStorage | null = getStorage()
): void {
  if (!storage) return;
  const drafts = readEditDrafts(storage);
  if (!draft && !drafts[channel]) return;
  delete drafts[channel];
  const entries = Object.entries(drafts);
  if (draft) entries.push([channel, draft]);
  try {
    storage.setItem(EDIT_DRAFTS_KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_EDIT_DRAFTS))));
  } catch {
    // 存储已满或被浏览器禁用：字只留在当前的编辑框里
  }
}
