/** 随应用进程加载：除了模拟网关，应用向任何地址发请求都拦下并记一笔，保证检查不碰真网关和外网 */
import { GATEWAY_URL } from './ports.mjs';

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith(`${GATEWAY_URL}/`) || url.startsWith('data:')) return realFetch(input, init);
  await realFetch(`${GATEWAY_URL}/blocked`, { method: 'POST', body: url }).catch(() => {});
  throw new TypeError(`浏览器检查期间不允许访问 ${url}`);
};
