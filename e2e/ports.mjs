/** 特意避开 3000（日常使用）和 8000（真网关） */
export const APP_PORT = 3610;
export const GATEWAY_PORT = 3611;
export const APP_URL = `http://127.0.0.1:${APP_PORT}`;
export const GATEWAY_URL = `http://127.0.0.1:${GATEWAY_PORT}`;
