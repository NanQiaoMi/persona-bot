import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireLock, gatewayReachable, lockAddress, needsBuild, whoIsOn } from '../scripts/launch-lib.mjs';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function serve(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return (server.address() as AddressInfo).port;
}

describe('要不要重新构建', () => {
  const setup = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'personabot-launch-'));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const at = (name: string, seconds: number) => fs.utimesSync(path.join(root, name), seconds, seconds);
    fs.mkdirSync(path.join(root, 'src', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'lib', 'a.ts'), '');
    fs.writeFileSync(path.join(root, 'src', 'lib', 'b.ts'), '');
    fs.mkdirSync(path.join(root, '.next'));
    fs.writeFileSync(path.join(root, '.next', 'BUILD_ID'), 'x');
    for (const name of ['src/lib/a.ts', 'src/lib/b.ts', 'src/lib', 'src']) at(name, 1000);
    at('.next/BUILD_ID', 2000);
    return { root, at };
  };

  it('没变过就不构建；没构建过、构建到一半都要', () => {
    const { root } = setup();
    expect(needsBuild(root)).toBe(false);
    fs.rmSync(path.join(root, '.next', 'BUILD_ID'));
    expect(needsBuild(root)).toBe(true);
  });

  it('改了、删了代码，或改了环境配置都要', () => {
    const { root, at } = setup();
    at('src/lib/a.ts', 3000);
    expect(needsBuild(root)).toBe(true);
    at('src/lib/a.ts', 1000);
    expect(needsBuild(root)).toBe(false);
    fs.rmSync(path.join(root, 'src', 'lib', 'b.ts'));
    expect(needsBuild(root)).toBe(true);
    at('src/lib', 1000);
    fs.writeFileSync(path.join(root, '.env.local'), '');
    expect(needsBuild(root)).toBe(true);
  });

  it('只是聊天数据变了不构建', () => {
    const { root } = setup();
    fs.mkdirSync(path.join(root, '.data'));
    fs.writeFileSync(path.join(root, '.data', 'settings.json'), '{}');
    expect(needsBuild(root)).toBe(false);
  });
});

describe('端口上是谁', () => {
  it('认得出自己、别的程序和空端口', async () => {
    const app = await serve((_req, res) => res.end(JSON.stringify({ status: 'healthy', storageMode: 'local-unified' })));
    const json = await serve((_req, res) => res.end(JSON.stringify({ status: 'ok' })));
    const html = await serve((_req, res) => res.writeHead(404).end('<html>'));
    expect(await whoIsOn(app)).toBe('app');
    expect(await whoIsOn(json)).toBe('other');
    expect(await whoIsOn(html)).toBe('other');
    const silent = await serve(() => {});
    expect(await whoIsOn(silent, 100)).toBe('other');

    const gone = http.createServer();
    await new Promise<void>((resolve) => gone.listen(0, '127.0.0.1', resolve));
    const { port } = gone.address() as AddressInfo;
    await new Promise((resolve) => gone.close(resolve));
    expect(await whoIsOn(port)).toBe('free');
  });

  it('网关要密钥也算开着，没人应答才算没开', async () => {
    let auth: string | undefined;
    const port = await serve((req, res) => {
      auth = req.headers.authorization;
      res.writeHead(401).end();
    });
    expect(await gatewayReachable(`http://127.0.0.1:${port}/v1/`)).toBe(true);
    expect(auth).toBeUndefined();
    expect(await gatewayReachable('http://127.0.0.1:1/v1')).toBe(false);
  });
});

describe('不会同时启动两份', () => {
  it('第二个拿不到，第一个退出后又能拿到', async () => {
    const address = lockAddress(path.join(os.tmpdir(), `test-${process.pid}-${Date.now()}`));
    const first = await acquireLock(address);
    expect(first).not.toBeNull();
    expect(await acquireLock(address)).toBeNull();
    await new Promise((resolve) => first!.close(resolve));
    const again = await acquireLock(address);
    expect(again).not.toBeNull();
    await new Promise((resolve) => again!.close(resolve));
  });

  it('Windows 上盘符大小写不同也算同一个项目', () => {
    expect(lockAddress('D:\\App', 'win32')).toBe(lockAddress('d:\\app', 'win32'));
    expect(lockAddress('/a', 'linux')).not.toBe(lockAddress('/b', 'linux'));
  });
});
