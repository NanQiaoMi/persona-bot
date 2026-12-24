import type { NextConfig } from "next";

// dev:lan 启动时由 scripts/lan.mjs 填入本机的局域网地址，开发模式下手机才能加载脚本
const lanHosts = (process.env.PERSONABOT_LAN_HOSTS || "").split(",").filter(Boolean);

const nextConfig: NextConfig = {
  output: 'standalone',
  ...(lanHosts.length > 0 ? { allowedDevOrigins: lanHosts } : {}),
  // 不让 next dev 自动改写 AGENTS.md：项目规则只由我们自己维护
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    // 有 src/proxy.ts 时 Next 默认把超过 10MB 的请求体静默截断；
    // 必须大于各接口自己的上限（最大为灵魂包导入 25MB），超限才会如实返回 413
    proxyClientMaxBodySize: '26mb',
  },
};

export default nextConfig;
