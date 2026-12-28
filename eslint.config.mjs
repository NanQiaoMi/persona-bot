import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // 直接引入会让构建把 exes/、.data/ 等私人数据算进 .next/standalone，原因见 src/lib/node-io.ts
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/node-io.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: ["fs", "fs/promises", "path", "node:fs", "node:fs/promises", "node:path"].map((name) => ({
            name,
            message: "请改从 '@/lib/node-io' 引入，否则构建会把私人数据复制进 .next/standalone。",
          })),
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // 演示视频工程（独立依赖与配置，见 demo-video/README.md）
    "demo-video/**",
  ]),
]);

export default eslintConfig;
