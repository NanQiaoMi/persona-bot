#!/usr/bin/env node
/**
 * 构建后自动执行（npm 的 postbuild）：核对 .next/standalone 里只有运行所需的文件。
 * 用白名单而不是黑名单：以后新增的数据目录、文档目录也能拦住。
 * 只检查、不删除；发现多余文件就让构建失败。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// .env / .env.production 是 Next 有意复制的运行配置，允许存在但会提醒
const ENV_FILES = ['.env', '.env.production'];
const ALLOWED = new Set(['.next', 'node_modules', 'package.json', 'server.js', ...ENV_FILES]);

/** 返回不该出现的顶层文件或目录（相对 standalone 目录） */
export function findUnexpected(standaloneDir, relativeAppDir = '') {
  const appParts = relativeAppDir.split(/[\\/]/).filter(Boolean);
  const unexpected = [];
  const report = (full) => unexpected.push(path.relative(standaloneDir, full).split(path.sep).join('/'));
  // 项目位于更大的工作区时，产物会按相对路径多套几层目录，逐层往里核对
  const visit = (dir, depth) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (depth < appParts.length) {
        if (name === appParts[depth]) visit(full, depth + 1);
        else if (name !== 'node_modules') report(full);
      } else if (!ALLOWED.has(name)) {
        report(full);
      }
    }
  };
  visit(standaloneDir, 0);
  return unexpected.sort();
}

function main() {
  const distDir = path.resolve('.next');
  const standaloneDir = path.join(distDir, 'standalone');
  const { relativeAppDir = '' } = JSON.parse(
    fs.readFileSync(path.join(distDir, 'required-server-files.json'), 'utf8')
  );
  const appDir = path.join(standaloneDir, relativeAppDir);
  if (!fs.existsSync(path.join(appDir, 'server.js'))) {
    throw new Error(`没找到 ${path.join(appDir, 'server.js')}，无法核对构建产物`);
  }

  const unexpected = findUnexpected(standaloneDir, relativeAppDir);
  if (unexpected.length > 0) {
    console.error('\n✗ .next/standalone 里混进了不该有的文件，可能含私人数据，请勿部署或分享：');
    for (const name of unexpected) console.error(`  - ${name}`);
    console.error('  多半是有代码绕过 src/lib/node-io.ts 直接用了 fs / path。\n');
    process.exit(1);
  }
  const envFiles = ENV_FILES.filter((name) => fs.existsSync(path.join(appDir, name)));
  if (envFiles.length > 0) {
    console.warn(`⚠ .next/standalone 带有 ${envFiles.join('、')}（Next 的固定行为），分享该目录前请先删掉其中的密钥。`);
  }
  console.log('✓ .next/standalone 只含运行所需文件，没有夹带私人数据');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
