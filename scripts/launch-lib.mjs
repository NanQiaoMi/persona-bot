/** 双击启动用到的判断。不启动、不改动任何东西，方便单独测试 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** 这些变了就要重新构建 */
const SOURCES = [
  'src',
  'public',
  'next.config.ts',
  'package.json',
  'package-lock.json',
  'postcss.config.mjs',
  'tsconfig.json',
  '.env',
  '.env.local',
  '.env.production',
  '.env.production.local',
];

/** 目录自己的时间也算：删掉文件时只有它会变 */
function changedSince(target, since) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) return false;
  if (stat.mtimeMs > since) return true;
  return stat.isDirectory() && fs.readdirSync(target).some((name) => changedSince(path.join(target, name), since));
}

/** 没构建过、构建到一半（BUILD_ID 最后才写）、或之后改过代码 */
export function needsBuild(root) {
  const built = fs.statSync(path.join(root, '.next', 'BUILD_ID'), { throwIfNoEntry: false });
  return !built || SOURCES.some((name) => changedSince(path.join(root, name), built.mtimeMs));
}

function listening(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(2000, () => done(true));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** 这个端口上是谁：free 没人用，app 是 PersonaBot，other 是别的程序 */
export async function whoIsOn(port, timeoutMs = 15_000) {
  // 浏览器打开 localhost 时可能先连 ::1，那边有别的程序也不行
  if (!(await listening('127.0.0.1', port))) return (await listening('::1', port)) ? 'other' : 'free';
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    const body = await res.json();
    return body?.storageMode === 'local-unified' || body?.status === 'unhealthy' ? 'app' : 'other';
  } catch {
    return 'other';
  }
}

/** 同一个项目同时只能有一个启动器。程序一退出系统就自动放开，不会留下锁死的文件 */
export function lockAddress(root, platform = process.platform) {
  const id = createHash('sha256').update(platform === 'win32' ? root.toLowerCase() : root).digest('hex').slice(0, 16);
  return platform === 'win32' ? `\\\\.\\pipe\\personabot-${id}` : path.join(os.tmpdir(), `personabot-${id}.sock`);
}

/** 拿到返回 server，已经有人在启动返回 null */
export async function acquireLock(address) {
  const listen = () =>
    new Promise((resolve, reject) => {
      const server = net.createServer((socket) => socket.destroy());
      server.once('error', reject);
      server.listen(address, () => resolve(server));
    });
  try {
    return await listen();
  } catch (err) {
    if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
    if (process.platform === 'win32') return null;
    // 非 Windows 上，强行结束后会留下没人用的文件
    const alive = await new Promise((resolve) => {
      const socket = net.connect(address);
      socket.once('connect', () => (socket.destroy(), resolve(true)));
      socket.once('error', () => resolve(false));
    });
    if (alive) return null;
    fs.rmSync(address, { force: true });
    return listen();
  }
}

/** 网关开着没有。只看有没有回应，不带密钥，也不产生模型调用 */
export async function gatewayReachable(baseUrl) {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}
