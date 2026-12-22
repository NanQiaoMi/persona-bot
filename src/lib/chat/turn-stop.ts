/**
 * 你点了「停止」：这一轮立刻作废。
 * 切走、刷新、关页面不算停止——那种情况服务端会在后台把回复写完并存档。
 */
export class TurnStoppedError extends Error {
  constructor() {
    super('Turn stopped by user');
    this.name = 'TurnStoppedError';
  }
}

export function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new TurnStoppedError();
}
