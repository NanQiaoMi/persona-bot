import type { MetadataRoute } from "next";

/** PWA 安装信息：图标由 scripts/gen-app-icons.mjs 生成 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "PersonaBot",
    short_name: "PersonaBot",
    description: "把真实聊天记录蒸馏成有记忆、有脾气的 TA。",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
