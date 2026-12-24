/** 同一个浏览器开了多个 PersonaBot 标签页时的分工：只有一个负责后台检查；有任何一个正被看着就不用提醒 */

const CHANNEL = 'personabot-presence';
const LOCK = 'personabot-background';

export interface TabPresence {
  /** 这个标签页是否负责后台检查 */
  isLeader(): boolean;
  /** 有没有任何标签页（包括自己）正被看着 */
  anyoneVisible(): Promise<boolean>;
  close(): void;
}

export function createTabPresence(deps: {
  isVisible: () => boolean;
  /** 浏览器的 Web Locks；局域网 http 等不安全的地址没有，那里也弹不了通知 */
  locks?: Pick<LockManager, 'request'>;
  waitMs?: number;
}): TabPresence {
  const { isVisible, locks, waitMs = 300 } = deps;
  const channel = new BroadcastChannel(CHANNEL);
  const waiting = new Set<() => void>();
  channel.onmessage = (event: MessageEvent) => {
    if (event.data === 'who' && isVisible()) channel.postMessage('here');
    else if (event.data === 'here') waiting.forEach((found) => found());
  };

  let leader = false;
  let release: () => void = () => {};
  const abort = new AbortController();
  // 一直占着，直到标签页关掉；浏览器会自动交给下一个
  locks
    ?.request(LOCK, { signal: abort.signal }, () => {
      if (abort.signal.aborted) return;
      leader = true;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    })
    .catch(() => {});

  return {
    isLeader: () => leader,
    anyoneVisible: async () => {
      if (isVisible()) return true;
      return new Promise<boolean>((resolve) => {
        const finish = (result: boolean) => {
          clearTimeout(timer);
          waiting.delete(found);
          resolve(result);
        };
        const found = () => finish(true);
        const timer = setTimeout(() => finish(isVisible()), waitMs);
        waiting.add(found);
        channel.postMessage('who');
      });
    },
    close: () => {
      leader = false;
      abort.abort();
      release();
      channel.close();
    },
  };
}
