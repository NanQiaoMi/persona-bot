/**
 * 用代码合成一首 120 BPM 的轻快电子流行配乐（无版权问题），段落与 remotion/beat.ts 对齐。
 *   node --experimental-strip-types --no-warnings scripts/gen-music.ts
 * 输出 public/music.wav（44.1kHz 立体声）。
 *
 * 编曲：C 大调 I–V–vi–IV（C G Am F）
 *   intro：滤波铺底 + 拨弦，最后一小节白噪声上升
 *   drop/groove：四踩底鼓 + 2/4 拍拍手 + 反拍镲 + 八分贝斯 + 侧链抽吸的和弦 + 拨弦主旋律
 *   break：第一小节全停只剩一声低音（「哦。」），第二小节起鼓慢慢回来
 *   outro：最后一个和弦重击后渐隐
 */
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BPM, SECTIONS, TOTAL_BARS } from '../remotion/beat.ts';

const RATE = 44100;
const BEAT_S = 60 / BPM;
const BAR_S = BEAT_S * 4;
const TOTAL_S = TOTAL_BARS * BAR_S + 2.5;
const N = Math.ceil(TOTAL_S * RATE);
const L = new Float32Array(N);
const R = new Float32Array(N);
/** 侧链包络：底鼓处压低铺底与贝斯，做出「抽吸」律动 */
const duck = new Float32Array(N).fill(1);

const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
let seed = 7;
const rand = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647 * 2 - 1;
};

function add(buf: Float32Array, i: number, v: number) {
  if (i >= 0 && i < N) buf[i] += v;
}
function addStereo(i: number, v: number, pan = 0) {
  add(L, i, v * Math.min(1, 1 - pan));
  add(R, i, v * Math.min(1, 1 + pan));
}

// ───────── 乐器 ─────────

function kick(t: number, gain = 1) {
  const start = Math.round(t * RATE);
  const len = Math.round(0.42 * RATE);
  let phase = 0;
  for (let i = 0; i < len; i += 1) {
    const s = i / RATE;
    const f = 48 + 110 * Math.exp(-s * 28);
    phase += (2 * Math.PI * f) / RATE;
    const env = Math.exp(-s * 7.5);
    const click = i < 90 ? rand() * 0.25 * (1 - i / 90) : 0;
    addStereo(start + i, (Math.sin(phase) * env + click) * 0.95 * gain);
  }
  // 侧链：80ms 压到 0.25，再用 250ms 恢复
  for (let i = 0; i < Math.round(0.33 * RATE); i += 1) {
    const s = i / RATE;
    const v = s < 0.02 ? 0.25 : 0.25 + 0.75 * Math.min(1, (s - 0.02) / 0.3);
    const j = start + i;
    if (j < N) duck[j] = Math.min(duck[j], v);
  }
}

function clap(t: number, gain = 1) {
  const start = Math.round(t * RATE);
  const len = Math.round(0.25 * RATE);
  let lp = 0;
  let hp = 0;
  for (let i = 0; i < len; i += 1) {
    const s = i / RATE;
    // 三次快速击打叠成「啪」
    const burst = [0, 0.011, 0.022].reduce((n, o) => n + (s >= o ? Math.exp(-(s - o) * (s - o < 0.012 ? 220 : 26)) : 0), 0) / 2;
    const n = rand();
    lp += 0.45 * (n - lp);
    hp = n - lp;
    const tone = Math.sin(2 * Math.PI * 190 * s) * Math.exp(-s * 40) * 0.25;
    const v = (hp * burst + tone) * 0.55 * gain;
    add(L, start + i, v * 0.95);
    add(R, start + i, v);
  }
}

function hat(t: number, open = false, gain = 1) {
  const start = Math.round(t * RATE);
  const len = Math.round((open ? 0.16 : 0.05) * RATE);
  let lp = 0;
  for (let i = 0; i < len; i += 1) {
    const s = i / RATE;
    const n = rand();
    lp += 0.7 * (n - lp);
    const v = (n - lp) * Math.exp(-s * (open ? 22 : 70)) * 0.22 * gain;
    add(L, start + i, v * 0.8);
    add(R, start + i, v * 1.1);
  }
}

function crash(t: number, gain = 1) {
  const start = Math.round(t * RATE);
  const len = Math.round(1.8 * RATE);
  let lp = 0;
  for (let i = 0; i < len; i += 1) {
    const s = i / RATE;
    const n = rand();
    lp += 0.5 * (n - lp);
    addStereo(start + i, (n - lp) * Math.exp(-s * 2.4) * 0.22 * gain, Math.sin(i / 900) * 0.4);
  }
}

/** 白噪声上升：转场前一小节 */
function riser(t: number, dur: number, gain = 1) {
  const start = Math.round(t * RATE);
  const len = Math.round(dur * RATE);
  let lp = 0;
  for (let i = 0; i < len; i += 1) {
    const p = i / len;
    const n = rand();
    lp += (0.02 + 0.5 * p * p) * (n - lp);
    addStereo(start + i, lp * p * p * 0.5 * gain, Math.sin(p * 12) * 0.5);
  }
}

/** 锯齿波（PolyBLEP 去锯齿） */
function saw(phase: number, dt: number) {
  let v = 2 * phase - 1;
  if (phase < dt) {
    const x = phase / dt;
    v -= x + x - x * x - 1;
  } else if (phase > 1 - dt) {
    const x = (phase - 1) / dt;
    v -= x * x + x + x + 1;
  }
  return v;
}

/** 和弦铺底：每音 3 个失谐锯齿 + 低通，受侧链控制 */
function pad(t: number, dur: number, notes: number[], cutoff: number, gain = 1) {
  const start = Math.round(t * RATE);
  const len = Math.round(dur * RATE);
  const voices = notes.flatMap((m) => [-0.09, 0, 0.08].map((d, k) => ({ f: midiHz(m + d), ph: (k * 0.31 + m * 0.07) % 1, pan: (k - 1) * 0.6 })));
  let lpL = 0;
  let lpR = 0;
  const a = 1 - Math.exp((-2 * Math.PI * cutoff) / RATE);
  for (let i = 0; i < len; i += 1) {
    const s = i / RATE;
    let vl = 0;
    let vr = 0;
    for (const v of voices) {
      const dt = v.f / RATE;
      v.ph = (v.ph + dt) % 1;
      const x = saw(v.ph, dt);
      vl += x * (1 - v.pan) * 0.5;
      vr += x * (1 + v.pan) * 0.5;
    }
    lpL += a * (vl - lpL);
    lpR += a * (vr - lpR);
    const env = Math.min(1, s / 0.02) * Math.min(1, (dur - s) / 0.05);
    const g = (0.055 / notes.length) * env * gain;
    add(L, start + i, lpL * g);
    add(R, start + i, lpR * g);
  }
}

function bassNote(t: number, dur: number, midi: number, gain = 1) {
  const start = Math.round(t * RATE);
  const len = Math.round(dur * RATE);
  const f = midiHz(midi);
  let ph = 0;
  let lp = 0;
  for (let i = 0; i < len; i += 1) {
    const s = i / RATE;
    const dt = f / RATE;
    ph = (ph + dt) % 1;
    const cutoff = 260 + 900 * Math.exp(-s * 18);
    lp += (1 - Math.exp((-2 * Math.PI * cutoff) / RATE)) * (saw(ph, dt) - lp);
    const env = Math.min(1, s / 0.004) * Math.min(1, (dur - s) / 0.02);
    addStereo(start + i, (lp * 0.9 + Math.sin(2 * Math.PI * f * s) * 0.5) * env * 0.32 * gain);
  }
}

/** 拨弦主旋律：方波+三角混合，快速衰减，带 3/8 拍乒乓回声 */
function pluck(t: number, midi: number, gain = 1) {
  const f = midiHz(midi);
  const len = Math.round(0.45 * RATE);
  const echoes = [
    { delay: 0, g: 1, pan: 0 },
    { delay: BEAT_S * 0.75, g: 0.35, pan: -0.7 },
    { delay: BEAT_S * 1.5, g: 0.15, pan: 0.7 },
  ];
  for (const e of echoes) {
    const start = Math.round((t + e.delay) * RATE);
    let lp = 0;
    for (let i = 0; i < len; i += 1) {
      const s = i / RATE;
      const ph = (f * s) % 1;
      const sq = ph < 0.5 ? 1 : -1;
      const tri = 4 * Math.abs(ph - 0.5) - 1;
      const cutoff = 600 + 4200 * Math.exp(-s * 14);
      lp += (1 - Math.exp((-2 * Math.PI * cutoff) / RATE)) * ((sq * 0.5 + tri * 0.6) - lp);
      const env = Math.exp(-s * 9) * Math.min(1, s / 0.003);
      addStereo(start + i, lp * env * 0.17 * gain * e.g, e.pan);
    }
  }
}

/** 闪亮的高音铃（开场通知、转折点） */
function bell(t: number, midi: number, gain = 1) {
  const start = Math.round(t * RATE);
  const len = Math.round(1.2 * RATE);
  const f = midiHz(midi);
  for (let i = 0; i < len; i += 1) {
    const s = i / RATE;
    const v = (Math.sin(2 * Math.PI * f * s) * 0.6 + Math.sin(2 * Math.PI * f * 2.76 * s) * 0.2 * Math.exp(-s * 8)) * Math.exp(-s * 3.5) * Math.min(1, s / 0.002);
    addStereo(start + i, v * 0.16 * gain, 0.2);
  }
}

// ───────── 编曲 ─────────

// C G Am F（根音 MIDI 与三和弦）
const CHORDS = [
  { root: 36, notes: [60, 64, 67, 72] }, // C
  { root: 43, notes: [59, 62, 67, 71] }, // G
  { root: 45, notes: [60, 64, 69, 72] }, // Am
  { root: 41, notes: [60, 65, 69, 72] }, // F
];

// 4 小节主旋律：[八分音符位置, MIDI]
const HOOK: Array<Array<[number, number]>> = [
  [[0, 76], [2, 79], [3, 81], [4, 79], [5, 76], [7, 74]],
  [[0, 74], [2, 79], [4, 74], [5, 76], [6, 74]],
  [[0, 72], [2, 76], [3, 81], [4, 79], [5, 76], [7, 72]],
  [[0, 77], [1, 76], [2, 77], [4, 81], [5, 79], [6, 77], [7, 76]],
];

let barIndex = 0;
for (const sec of SECTIONS) {
  for (let k = 0; k < sec.bars; k += 1) {
    const bar = barIndex + k;
    const t0 = bar * BAR_S;
    const chord = CHORDS[bar % 4];
    const first = k === 0;
    const last = k === sec.bars - 1;

    if (sec.music === 'intro') {
      pad(t0, BAR_S, chord.notes, 700 + k * 400, 0.9);
      HOOK[bar % 4].forEach(([step, m], j) => j % 2 === 0 && pluck(t0 + step * BEAT_S * 0.5, m, 0.8));
      if (k < 3) [0, 1, 2].forEach((n) => k === 0 && bell(t0 + 0.25 + n * BEAT_S * 1.2, 88 + n * 2, 0.9));
      if (last) riser(t0, BAR_S, 1);
      continue;
    }

    if (sec.music === 'break' && k === 0) {
      // 「懒得理你」→「哦。」：一拍后音乐骤停，只留一声低沉的贝斯
      kick(t0);
      clap(t0 + BEAT_S, 0.7);
      bassNote(t0 + BEAT_S * 2, BEAT_S * 2, 33, 1.2);
      pad(t0, BEAT_S * 1, chord.notes, 900, 0.8);
      continue;
    }

    const fullGroove = sec.music !== 'outro' || k < sec.bars - 1;
    if (first && sec.music !== 'break') crash(t0, sec.music === 'drop' ? 1.2 : 0.7);

    if (fullGroove) {
      for (let q = 0; q < 4; q += 1) kick(t0 + q * BEAT_S, sec.music === 'break' && k === 1 && q < 2 ? 0.6 : 1);
      clap(t0 + BEAT_S, 1);
      clap(t0 + BEAT_S * 3, 1);
      for (let e = 0; e < 8; e += 1) {
        const t = t0 + e * BEAT_S * 0.5;
        if (e % 2 === 1) hat(t, e === 7 && last, 1);
        else if (sec.music === 'groove' || sec.music === 'outro') hat(t, false, 0.4);
      }
      // 八分贝斯：根音与高八度交替
      for (let e = 0; e < 8; e += 1) bassNote(t0 + e * BEAT_S * 0.5, BEAT_S * 0.45, chord.root + (e % 2 === 1 ? 12 : 0));
      pad(t0, BAR_S, chord.notes, sec.music === 'drop' ? 2400 : 1900, 1);
      // 主旋律：drop 与偶数段完整，其余隔小节出现，避免太满
      if (sec.music === 'drop' || sec.music === 'outro' || bar % 2 === 0 || sec.id === 'group') {
        HOOK[bar % 4].forEach(([step, m]) => pluck(t0 + step * BEAT_S * 0.5, m, 1));
      }
    } else {
      // 结尾：最后一小节重击收尾
      kick(t0, 1.2);
      crash(t0, 1.3);
      bassNote(t0, BAR_S, 36, 1.1);
      pad(t0, BAR_S + 1.5, [60, 64, 67, 72, 76], 2600, 1.4);
      bell(t0, 84, 1);
      bell(t0 + 0.02, 91, 0.6);
    }

    // 下一段换场前：最后一拍加一个短上升
    if (last && sec.music !== 'outro') riser(t0 + BEAT_S * 2, BEAT_S * 2, 0.5);
  }
  barIndex += sec.bars;
}

// ───────── 混音与导出 ─────────

// 侧链作用在整体上会把鼓也压掉，所以这里只做轻度整体抽吸（主要作用于持续音）
for (let i = 0; i < N; i += 1) {
  const d = 0.55 + 0.45 * duck[i];
  L[i] *= d;
  R[i] *= d;
}
let peak = 0;
for (let i = 0; i < N; i += 1) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const norm = 0.95 / Math.max(peak, 1e-6);
const out = Buffer.alloc(N * 4);
for (let i = 0; i < N; i += 1) {
  const fade = Math.min(1, (N - i) / (RATE * 1.2));
  const l = Math.tanh(L[i] * norm * 1.25) * fade;
  const r = Math.tanh(R[i] * norm * 1.25) * fade;
  out.writeInt16LE(Math.round(l * 32000), i * 4);
  out.writeInt16LE(Math.round(r * 32000), i * 4 + 2);
}
const header = Buffer.alloc(44);
header.write('RIFF', 0);
header.writeUInt32LE(36 + out.length, 4);
header.write('WAVEfmt ', 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(2, 22);
header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 4, 28);
header.writeUInt16LE(4, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(out.length, 40);

const here = path.dirname(fileURLToPath(import.meta.url));
const file = path.resolve(here, '../public/music.wav');
await mkdir(path.dirname(file), { recursive: true });
await writeFile(file, Buffer.concat([header, out]));
console.log(`配乐已生成：${file}（${TOTAL_S.toFixed(1)} 秒，${BPM} BPM，${TOTAL_BARS} 小节）`);
