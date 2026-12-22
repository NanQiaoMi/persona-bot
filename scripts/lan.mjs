#!/usr/bin/env node
/**
 * 让同一 Wi-Fi 下的手机、平板访问：npm run dev:lan / npm run start:lan
 * 必须有访问口令：优先用 PERSONABOT_ACCESS_CODE，没有就自动生成一个并保存在 .data/access-code。
 */
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const MIN_LENGTH = 6;
const [mode, ...extraArgs] = process.argv.slice(2);
if (mode !== 'dev' && mode !== 'start') {
  console.error('用法：node scripts/lan.mjs <dev|start> [next 参数]');
  process.exit(1);
}

const root = process.cwd();
const require = createRequire(import.meta.url);
require('@next/env').loadEnvConfig(root, mode === 'dev', { info: () => {}, error: console.error });

const codeFile = path.join(process.env.PERSONABOT_DATA_ROOT?.trim() || root, '.data', 'access-code');

function resolveCode() {
  const fromEnv = process.env.PERSONABOT_ACCESS_CODE?.trim();
  if (fromEnv) return fromEnv;
  try {
    const saved = fs.readFileSync(codeFile, 'utf8').trim();
    if (saved) return saved;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const generated = String(randomInt(0, 100_000_000)).padStart(8, '0');
  fs.mkdirSync(path.dirname(codeFile), { recursive: true });
  fs.writeFileSync(codeFile, `${generated}\n`, { mode: 0o600 });
  return generated;
}

const code = resolveCode();
if (code.length < MIN_LENGTH) {
  console.error(`访问口令至少 ${MIN_LENGTH} 位，未启动。请修改 PERSONABOT_ACCESS_CODE 或 ${codeFile}`);
  process.exit(1);
}

// 跳过 VPN / 虚拟机网卡，那些地址手机打不开
const hosts = Object.entries(os.networkInterfaces())
  .filter(([name]) => !/^(utun|tun|tap|wg|ppp|docker|br-|veth|vmnet|vboxnet|bridge)/i.test(name))
  .flatMap(([, list]) => list)
  .filter((n) => n && n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.'))
  .map((n) => n.address);

const portFlag = extraArgs.findIndex((a) => a === '-p' || a === '--port');
const port = (portFlag >= 0 && extraArgs[portFlag + 1]) || process.env.PORT || '3000';

console.log('\n📱 手机和电脑连同一个 Wi-Fi，在手机浏览器打开：');
for (const host of hosts) console.log(`   http://${host}:${port}`);
if (hosts.length === 0) console.log('   （没找到局域网地址，请先连上 Wi-Fi）');
console.log(`🔑 访问口令：${code}\n`);

const child = spawn(
  process.execPath,
  [require.resolve('next/dist/bin/next'), mode, '-H', '0.0.0.0', ...extraArgs],
  {
    stdio: 'inherit',
    env: { ...process.env, PERSONABOT_ACCESS_CODE: code, PERSONABOT_LAN_HOSTS: hosts.join(',') },
  }
);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (exitCode) => process.exit(exitCode ?? 0));
