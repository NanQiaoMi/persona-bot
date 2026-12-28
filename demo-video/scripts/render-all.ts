/**
 * 渲染全部成片：横版、竖版、两张封面，输出到 demo-video/out/。
 *   node --experimental-strip-types --no-warnings scripts/render-all.ts [Demo16x9 Demo9x16 Cover16x9 Cover3x4]
 *
 * 配乐 public/music.wav 由 scripts/gen-music.ts 合成（npm run render 会先生成）。
 * 用系统 Chrome 渲染（macOS 13 上 Remotion 自带的无头浏览器不可用）。
 */
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const OUT = path.join(ROOT, 'out');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const targets = process.argv.slice(2);
const all = ['Demo16x9', 'Demo9x16', 'Cover16x9', 'Cover3x4'];
const ids = targets.length ? targets : all;
if (!existsSync(path.join(ROOT, 'public/music.wav'))) throw new Error('缺少 public/music.wav，先运行 npm run music');
const hasBgm = false;

await mkdir(OUT, { recursive: true });
console.log('打包 Remotion 工程…');
const serveUrl = await bundle({ entryPoint: path.join(ROOT, 'remotion/index.ts'), publicDir: path.join(ROOT, 'public') });

for (const id of ids) {
  const inputProps = { hasBgm };
  const composition = await selectComposition({ serveUrl, id, inputProps, browserExecutable: CHROME });
  if (id.startsWith('Cover')) {
    const output = path.join(OUT, `personabot-${id.toLowerCase()}.png`);
    await renderStill({ serveUrl, composition, output, inputProps, browserExecutable: CHROME });
    console.log(`✔ ${output}`);
    continue;
  }
  const output = path.join(OUT, `personabot-demo-${id === 'Demo16x9' ? '16x9' : '9x16'}.mp4`);
  let lastPct = -10;
  await renderMedia({
    serveUrl,
    composition,
    codec: 'h264',
    crf: 18,
    outputLocation: output,
    inputProps,
    browserExecutable: CHROME,
    concurrency: Number(process.env.RENDER_CONCURRENCY || 4),
    timeoutInMilliseconds: 120_000,
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 100);
      if (pct >= lastPct + 10) {
        lastPct = pct;
        console.log(`  ${id} ${pct}%`);
      }
    },
  });
  console.log(`✔ ${output}`);
}
