import { defineConfig } from 'vitest/config';
import os from 'os';
import path from 'path';

// 每次测试运行使用独立的临时数据目录（其下每个测试文件再各用一个子目录），绝不读写项目里的真实 exes/ 与 .data/
const testDataRoot = path.join(os.tmpdir(), `personabot-test-${process.pid}-${Date.now()}`);

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // Windows 读写大量小文件慢得多，备份这类测试默认的 5 秒不够
    testTimeout: process.platform === 'win32' ? 30_000 : 5_000,
    hookTimeout: process.platform === 'win32' ? 30_000 : 10_000,
    include: ['tests/**/*.test.ts'],
    env: {
      PERSONABOT_DATA_ROOT: testDataRoot,
    },
    globalSetup: ['./tests/setup/isolated-data-root.ts'],
    setupFiles: ['./tests/setup/per-file-data-root.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
