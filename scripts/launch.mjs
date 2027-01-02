#!/usr/bin/env node
/**
 * 双击「启动 PersonaBot.cmd」时运行：需要时先构建，启动后自动打开页面。
 * 已经开着就只打开页面。模型网关不归这里管，没开只提醒，不替你启动。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { acquireLock, gatewayReachable, lockAddress, needsBuild, whoIsOn } from './launch-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 3000;
const url = `http://localhost:${port}`;
const nextBin = path.join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 退出码非 0 时，cmd 窗口会停住，让你看完原因 */
function stop(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

function openPage() {
  // 自动测试时不弹浏览器
  if (process.env.PERSONABOT_NO_OPEN) return;
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', () => console.log(`没能自动打开浏览器，请手动打开 ${url}`));
  child.unref();
}

async function build() {
  console.log('正在准备（第一次用或更新后需要，大约一分钟）…');
  const output = [];
  const child = spawn(process.execPath, [nextBin, 'build'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  const code = await new Promise((resolve) => child.on('close', resolve));
  if (code === 0) return;
  console.error(Buffer.concat(output).toString('utf8').split('\n').slice(-40).join('\n'));
  stop('没有准备成功，原因见上面。如果刚更新过代码，先在这个文件夹里运行 npm install，再双击一次。');
}

async function warnIfGatewayOff() {
  const data = await fetch(`http://127.0.0.1:${port}/api/settings`, { signal: AbortSignal.timeout(10_000) })
    .then((r) => r.json())
    .catch(() => null);
  const baseUrl = data?.settings?.llmBaseUrl;
  if (!baseUrl || (await gatewayReachable(baseUrl))) return;
  console.log(`\n⚠ 模型服务没有回应（${new URL(baseUrl).host}），TA 现在只能用离线回复。`);
  console.log('  请自己打开模型网关；打开后不用重启这里，回到页面就会更新。');
}

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 20 || (major === 20 && minor < 9)) stop(`Node.js 版本太旧（现在是 ${process.versions.node}），需要 20.9 以上。`);
  if (!fs.existsSync(nextBin)) stop('还没有安装依赖。请先在这个文件夹里运行 npm install，再双击一次。');

  const before = await whoIsOn(port);
  if (before === 'app') {
    console.log(`PersonaBot 已经开着，直接打开 ${url}`);
    return openPage();
  }
  if (before === 'other') stop(`${port} 端口被别的程序占用了，没有启动。请先关掉那个程序，再双击一次。`);

  const lock = await acquireLock(lockAddress(root));
  if (!lock) {
    console.log('PersonaBot 正在启动，好了会自动打开页面，不用再点。');
    return sleep(4000);
  }
  if (needsBuild(root)) await build();

  console.log('正在启动…');
  const server = spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // 只留有用的：启动横幅和 standalone 提示与你无关
  let ready = false;
  createInterface({ input: server.stdout }).on('line', (line) => ready && console.log(line));
  createInterface({ input: server.stderr }).on('line', (line) => line.includes('output: standalone') || console.error(line));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => server.kill());
  server.on('exit', (code) => {
    if (!ready) stop('没有启动成功，原因见上面。');
    process.exit(code ?? 0);
  });

  const deadline = Date.now() + 60_000;
  while ((await whoIsOn(port)) !== 'app') {
    if (Date.now() > deadline) {
      server.removeAllListeners('exit');
      server.kill();
      stop('等了一分钟还没启动好，已经停下。请再双击一次。');
    }
    await sleep(300);
  }
  ready = true;
  // Next 会把窗口标题改成 next-server，改回来
  process.title = 'PersonaBot';
  console.log(`\n✓ 已启动：${url}`);
  console.log('  关掉这个窗口就是退出 PersonaBot。');
  openPage();
  await warnIfGatewayOff();
}

await main();
