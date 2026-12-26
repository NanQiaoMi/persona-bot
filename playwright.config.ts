import { defineConfig } from '@playwright/test';
import { APP_URL } from './e2e/ports.mjs';

/** 常用流程的浏览器检查：先 npm run build，再 npm run test:e2e。环境见 e2e/server.mjs */
export default defineConfig({
  testDir: './e2e',
  // 放在 node_modules 里，不会误提交
  outputDir: './node_modules/.cache/playwright',
  // 共用一份临时数据：三个文件各用各的角色，互不影响，两个一起跑
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  // 不自动重试：偶尔失败也要看得见
  retries: 0,
  timeout: 60_000,
  // TA 会模拟打字，一条回复要八九秒，CI 机器更慢
  expect: { timeout: 25_000 },
  reporter: 'list',
  use: {
    baseURL: APP_URL,
    // 跳过启动动画
    contextOptions: { reducedMotion: 'reduce' },
    locale: 'zh-CN',
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node e2e/server.mjs',
    url: `${APP_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
  },
});
