import type { ConversationMessage } from '@/lib/storage/types';

/** 你改的是哪一句：id 是页面上的，刚发出的消息与服务端 id 不同，再按时间对 */
export interface EditTarget {
  id: string;
  at?: string;
}

/** 改了重发没有生效，聊天记录原样未动；message 直接给你看 */
export class EditNotAppliedError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'EditNotAppliedError';
  }
}

/**
 * 找到要改的那句。没存过（当时没发出去）返回 undefined，按新消息处理；
 * 之后又聊过别的（比如在另一个窗口）就不能改，否则会连着删掉后面的聊天。
 */
export function findEditedMessage(
  stored: ConversationMessage[],
  target: EditTarget
): ConversationMessage | undefined {
  const users = stored.filter((m) => m.role === 'user');
  const original =
    users.find((m) => m.id === target.id) ??
    (target.at ? users.findLast((m) => m.timestamp === target.at) : undefined);
  if (original && original !== users[users.length - 1]) {
    throw new EditNotAppliedError('EDIT_STALE', '这句话之后又聊过别的，改不了了。刷新一下能看到最新的聊天');
  }
  return original;
}
