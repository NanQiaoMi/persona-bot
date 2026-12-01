// 用法：node scripts/gen-app-icons.mjs
// 从 src/lib/brand/app-mark.ts 生成全部应用图标文件：
//   src/app/icon.svg         浏览器标签图标（透明底，跟随系统深浅色）
//   src/app/favicon.ico      旧浏览器兜底（16/32/48，主 bot 外圈涂白，深色标签栏上也看得清）
//   src/app/apple-icon.png   iPhone「添加到主屏幕」（180，白底，系统自己切圆角）
//   public/icon-192.png、public/icon-512.png        PWA 安装图标（白色圆角底）
//   public/icon-maskable-512.png                     PWA 自适应图标（满版白底，标志在安全区内）
// 改了造型或颜色后重新运行本脚本，并把生成的文件一起提交。
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createJiti } from "jiti";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const { buildAppMarkSvg } = await jiti.import(path.join(root, "src/lib/brand/app-mark.ts"));

const out = (p) => path.join(root, p);

async function png(svg, size) {
  return sharp(Buffer.from(svg), { density: 72 * Math.max(1, size / 64) })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** 把若干 PNG 打包成 .ico（ICO 允许直接内嵌 PNG） */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const { size, data } of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

// 1. 浏览器标签图标：透明底，系统深色时主 bot 变白
const faviconSvg = buildAppMarkSvg({ adaptive: true, idPrefix: "pb" });
await writeFile(out("src/app/icon.svg"), faviconSvg + "\n");

// 2. favicon.ico：位图没法跟随深浅色，给主 bot 外圈涂白，浅色上看不出、深色上托住黑色主 bot
const icoSvg = buildAppMarkSvg({ gapFill: "#FFFFFF" });
const icoImages = await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await png(icoSvg, size) })));
await writeFile(out("src/app/favicon.ico"), ico(icoImages));

// 3. iPhone 主屏：满版白底（iOS 自己切圆角），留出边距
const appleSvg = buildAppMarkSvg({ background: { color: "#FFFFFF", radius: 0 }, scale: 0.74 });
await writeFile(out("src/app/apple-icon.png"), await png(appleSvg, 180));

// 4. PWA 安装图标：白色圆角底
const pwaSvg = buildAppMarkSvg({ background: { color: "#FFFFFF", radius: 0.225 }, scale: 0.74 });
await writeFile(out("public/icon-192.png"), await png(pwaSvg, 192));
await writeFile(out("public/icon-512.png"), await png(pwaSvg, 512));

// 5. PWA 自适应图标：安卓会裁成圆形 / 圆角，标志必须落在中间 80% 的安全圆里
const maskableSvg = buildAppMarkSvg({ background: { color: "#FFFFFF", radius: 0 }, scale: 0.6 });
await writeFile(out("public/icon-maskable-512.png"), await png(maskableSvg, 512));

console.log("应用图标已生成");
