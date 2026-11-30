/** 组内统一宽度的封顶：超过这个宽度的长消息在封顶内换行，避免把整组拉宽。 */
export const BUBBLE_RUN_MAX_WIDTH = 420;

/**
 * 计算同一组气泡的统一宽度。
 * - 有效气泡少于 2 个时返回 null：单条消息不参与等宽，保持自然宽度。
 * - 统一宽度取组内最宽一条，并封顶到 cap；超过封顶的长消息也在 cap 内换行，
 *   保证同一组不会同时出现两种宽度。
 */
export function computeRunTargetWidth(
  naturalWidths: readonly number[],
  cap: number = BUBBLE_RUN_MAX_WIDTH
): number | null {
  const positive = naturalWidths.filter((width) => width > 0);
  if (positive.length < 2) return null;
  const max = Math.max(...positive);
  return Math.max(1, Math.ceil(Math.min(max, cap)));
}
