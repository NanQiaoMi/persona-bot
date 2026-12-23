/** 服务启动时执行一次：开始定时清理媒体回收目录和清空过的聊天 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NEXT_PHASE !== 'phase-production-build') {
    const { startMediaTrashSweeper } = await import('@/lib/media/media-cleanup');
    startMediaTrashSweeper();
  }
}
