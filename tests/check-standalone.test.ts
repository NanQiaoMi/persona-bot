import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findUnexpected } from '../scripts/check-standalone.mjs';

describe('构建产物核对', () => {
  let root: string;
  const put = (file: string) => {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, 'x');
  };
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('只有运行所需文件时通过', () => {
    ['server.js', 'package.json', '.next/BUILD_ID', 'node_modules/next/index.js', '.env'].forEach(put);
    expect(findUnexpected(root)).toEqual([]);
  });

  it('私人数据和无关目录都会被指出', () => {
    ['server.js', 'exes/a/meta.json', '.data/settings.json', 'docs/a.md', '.env.local'].forEach(put);
    expect(findUnexpected(root)).toEqual(['.data', '.env.local', 'docs', 'exes']);
  });

  it('项目位于更大的工作区时，内外两层都核对', () => {
    ['node_modules/a.js', 'exes/a.json', 'apps/bot/server.js', 'apps/bot/.data/a.json', 'apps/other/a.ts'].forEach(put);
    expect(findUnexpected(root, 'apps/bot')).toEqual(['apps/bot/.data', 'apps/other', 'exes'].sort());
  });
});
