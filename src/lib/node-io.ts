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

export { createReadStream, fs, path };
