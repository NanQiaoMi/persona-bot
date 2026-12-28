/**
 * 服务端读写本机文件统一从这里取 fs / path，不要直接 import（ESLint 会拦）。
 *
 * 构建工具会分析直接引入的 fs / path 调用，把「可能读到」的文件都复制进 .next/standalone。
 * 我们的数据路径是运行时拼出来的，它推算不出来，就会把 exes/、.data/ 乃至整个项目算进去。
 * 从自己的模块转手一次，它便不再推算；运行时行为不变。scripts/check-standalone.mjs 会在构建后核对。
 */
import { createReadStream } from 'fs';
import fs from 'fs/promises';
import path from 'path';

/** Windows 上目标正被读取、或被杀毒软件扫描时，改名会短暂报这几种错；其他系统报这些错是真没权限 */
const WINDOWS_BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_ATTEMPTS = 12;

/** 改名（含覆盖替换）。数据文件一律用它而不是 fs.rename：Windows 上碰到占用会稍等再试，约 1 秒后仍不行才报错 */
async function renameFile(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fs.rename(from, to);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? '';
      if (process.platform !== 'win32' || !WINDOWS_BUSY.has(code) || attempt >= RENAME_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.min(10 * attempt, 100) + Math.random() * 20));
    }
  }
}

export { createReadStream, fs, path, renameFile };
