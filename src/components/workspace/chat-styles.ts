/** 单聊 / 群聊 AI 气泡共用表面：20px 圆角 + 朝向对方的 6px 角 */
export const AI_BUBBLE_SURFACE =
  "rounded-[20px] rounded-tl-[6px] bg-[var(--bg-bubble-ai)] border border-[var(--border-hairline)] shadow-[0_1px_2px_rgba(0,0,0,0.025)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.035),0_2px_8px_rgba(0,0,0,0.2)] px-4 py-2.5";

/** 群聊成员气泡：表面规则与单聊一致，宽度相对头像右侧的内容列 */
export const GROUP_BUBBLE_SURFACE = `${AI_BUBBLE_SURFACE} max-w-[82%] sm:max-w-[78%] break-words`;

/** 时间线 / 系统提示 / 新消息线共用的上下留白（列表空间之外再加 4px） */
export const CHAT_SYSTEM_ROW_SPACING = "py-1";
