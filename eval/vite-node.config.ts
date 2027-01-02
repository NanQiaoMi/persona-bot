import path from 'node:path';
import { defineConfig } from 'vitest/config';

/** 评测脚本的运行配置（npm run eval:*） */
export default defineConfig({
  // vite-node 会把 .env 全部读进来；指到没有 .env 的目录，免得评测悄悄用上你的真实密钥
  envDir: __dirname,
  resolve: { alias: { '@': path.resolve(__dirname, '../src') } },
});
