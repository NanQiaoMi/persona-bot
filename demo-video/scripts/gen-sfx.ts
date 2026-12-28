/**
 * 用代码合成三个短音效（无版权问题）：pop 气泡弹出、ding 消息通知、whoosh 发送。
 *   node --experimental-strip-types scripts/gen-sfx.ts
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RATE = 44100;
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(here, '../public/sfx');

function wav(samples: Float32Array): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // 单声道
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function synth(seconds: number, fn: (t: number) => number): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i += 1) out[i] = fn(i / RATE);
  return out;
}

const pop = synth(0.12, (t) => {
  const f = 520 + 900 * (t / 0.12); // 上扬
  return Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 38) * 0.8;
});

const ding = synth(0.7, (t) =>
  (Math.sin(2 * Math.PI * 1318.5 * t) * 0.55 + Math.sin(2 * Math.PI * 1975.5 * t) * 0.25) *
  Math.exp(-t * 6) *
  Math.min(1, t * 400)
);

let last = 0;
const whoosh = synth(0.28, (t) => {
  const noise = Math.random() * 2 - 1;
  const cutoff = 0.05 + 0.25 * Math.sin((Math.PI * t) / 0.28); // 简单低通，形成「嗖」
  last += cutoff * (noise - last);
  return last * Math.sin((Math.PI * t) / 0.28) * 1.6;
});

await mkdir(OUT, { recursive: true });
await Promise.all([
  writeFile(path.join(OUT, 'pop.wav'), wav(pop)),
  writeFile(path.join(OUT, 'ding.wav'), wav(ding)),
  writeFile(path.join(OUT, 'whoosh.wav'), wav(whoosh)),
]);
console.log(`音效已生成：${OUT}`);
