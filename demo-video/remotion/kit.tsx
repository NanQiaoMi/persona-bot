/**
 * 动画素材库：团子、背景、卡点字幕、聊天窗口（含输入栏打字）、贴纸、品牌 logo。
 * 所有出场时间都以「帧」传入（用 beat.ts 的 b(n) 换算成拍）。
 */
import React from 'react';
import { AbsoluteFill, Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { BEAT } from './beat';
import { SHAPES } from './mascot-shapes';

export const FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
export const INK = '#15151a';

export const PERSONAS = {
  master: { name: '猫咪的bot', color: '#0A0A0C', shape: 'circle' },
  xiayou: { name: '夏柚', color: '#8B5CF6', shape: 'clover' },
  luxi: { name: '鹿汐', color: '#12B59C', shape: 'cloud' },
  chenye: { name: '陈野', color: '#F97316', shape: 'hexagon' },
  shenzhi: { name: '沈知意', color: '#F43F9E', shape: 'scallop' },
  zaozao: { name: '早早', color: '#9C6A3E', shape: 'pentagon' },
} as const;
export type PersonaKey = keyof typeof PERSONAS;

// ───────── 基础工具 ─────────

export function useLayout() {
  const { width, height } = useVideoConfig();
  return { W: width, H: height, vertical: height > width };
}

/** 每拍一次的脉冲（0~1，拍点处为 1，迅速衰减） */
export function useBeatPulse(offset = 0) {
  const frame = useCurrentFrame();
  const f = (((frame - offset) % BEAT) + BEAT) % BEAT;
  return Math.exp(-f / 3.5);
}

/** 弹出：在 at 帧开始，带回弹 */
export function usePop(at: number, damping = 11, stiffness = 170) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - at, fps, config: { damping, stiffness, mass: 0.8 } });
}

export function ease(frame: number, from: number, to: number, a = 0, b = 1) {
  return interpolate(frame, [from, to], [a, b], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) });
}

// ───────── 团子 ─────────

export type MascotMood = 'normal' | 'flat' | 'happy' | 'wide';

export const Mascot: React.FC<{
  persona: PersonaKey;
  size: number;
  /** 0~1：落地挤压 */
  squash?: number;
  mood?: MascotMood;
  blinkSeed?: number;
  /** 视线偏移（-1~1） */
  look?: [number, number];
  online?: boolean;
  shadow?: boolean;
  /** 白色描边，放在彩色背景上更醒目 */
  outline?: boolean;
  style?: React.CSSProperties;
}> = ({ persona, size, squash = 0, mood = 'normal', blinkSeed = 0, look = [0, 0], online, shadow = true, outline, style }) => {
  const frame = useCurrentFrame();
  const p = PERSONAS[persona];
  const shape = SHAPES[p.shape];
  const blink = (frame + blinkSeed * 37) % 96 > 91;
  const breathe = Math.sin((frame + blinkSeed * 11) / 14) * 0.022;
  const eyeH = mood === 'flat' ? 2.6 : blink ? 1.4 : mood === 'wide' ? 13.5 : 11.5;
  const eyeY = 24 + (11.5 - eyeH) / 2;
  const lx = look[0] * 3.2;
  const ly = look[1] * 2.4;
  return (
    <div style={{ position: 'relative', width: size, height: size, transform: `scale(${1 + squash * 0.1 + breathe}, ${1 - squash * 0.13 - breathe})`, transformOrigin: '50% 90%', ...style }}>
      <svg viewBox="0 0 64 64" width={size} height={size} style={{ overflow: 'visible', filter: [outline ? 'drop-shadow(4px 0 0 #fff) drop-shadow(-4px 0 0 #fff) drop-shadow(0 4px 0 #fff) drop-shadow(0 -4px 0 #fff)' : '', shadow ? 'drop-shadow(0 8px 14px rgba(0,0,0,.2))' : ''].join(' ').trim() || undefined }}>
        <path d={shape.path} fill={p.color} />
        {/* 顶部高光，让扁平团子多一点体积感 */}
        <path d={shape.path} fill="url(#mascotGloss)" opacity={0.5} />
        <defs>
          <linearGradient id="mascotGloss" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.35" />
            <stop offset="0.45" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g transform={`translate(${shape.eye[0] - 32 + lx} ${shape.eye[1] - 29.75 + ly})`}>
          {mood === 'happy' ? (
            <>
              <path d="M23.5 31 Q26.1 26 28.7 31" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" />
              <path d="M35.3 31 Q37.9 26 40.5 31" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" />
            </>
          ) : (
            <>
              <rect x="23.5" y={eyeY} width="5.2" height={eyeH} rx="2.6" fill="#fff" />
              <rect x="35.3" y={eyeY} width="5.2" height={eyeH} rx="2.6" fill="#fff" />
            </>
          )}
        </g>
      </svg>
      {online && <div style={{ position: 'absolute', right: size * 0.02, bottom: size * 0.04, width: size * 0.24, height: size * 0.24, borderRadius: '50%', background: '#22C55E', border: `${Math.max(2, size * 0.05)}px solid #fff` }} />}
    </div>
  );
};

// ───────── 背景：渐变光斑 + 漂浮光点 + 点阵 ─────────

export const Background: React.FC<{ colors: [string, string, string]; dark?: boolean; sparkles?: boolean }> = ({ colors, dark, sparkles = true }) => {
  const frame = useCurrentFrame();
  const { W, H } = useLayout();
  const pulse = useBeatPulse();
  const blobs = [
    { x: 0.15, y: 0.2, r: 0.55, c: colors[1], sx: 0.9, sy: 0.7 },
    { x: 0.85, y: 0.75, r: 0.6, c: colors[2], sx: 0.6, sy: 1.1 },
    { x: 0.7, y: 0.1, r: 0.35, c: colors[1], sx: 1.3, sy: 0.8 },
  ];
  return (
    <AbsoluteFill style={{ background: colors[0], overflow: 'hidden' }}>
      {blobs.map((bl, i) => {
        const r = Math.max(W, H) * bl.r * (1 + pulse * 0.02);
        const x = W * bl.x + Math.sin(frame / (45 * bl.sx) + i) * W * 0.05 - r / 2;
        const y = H * bl.y + Math.cos(frame / (50 * bl.sy) + i) * H * 0.05 - r / 2;
        return <div key={i} style={{ position: 'absolute', left: x, top: y, width: r, height: r, borderRadius: '50%', background: `radial-gradient(circle, ${bl.c} 0%, ${bl.c}00 68%)`, opacity: dark ? 0.55 : 0.85 }} />;
      })}
      <AbsoluteFill style={{ backgroundImage: `radial-gradient(${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.055)'} 1.6px, transparent 1.6px)`, backgroundSize: '34px 34px', transform: `translateY(${(frame * 0.4) % 34}px)` }} />
      {sparkles &&
        Array.from({ length: 14 }).map((_, i) => {
          const seed = (i * 7919) % 1000 / 1000;
          const x = ((seed * 1.7 + i * 0.13) % 1) * W;
          const y = (((i * 0.37 + seed) % 1) * H - frame * (0.4 + seed * 0.8) + H * 2) % (H * 1.1) - H * 0.05;
          const s = 6 + seed * 12;
          const tw = 0.35 + 0.65 * Math.abs(Math.sin(frame / (10 + seed * 14) + i));
          return <div key={i} style={{ position: 'absolute', left: x, top: y, width: s, height: s, borderRadius: '50%', background: dark ? '#fff' : colors[i % 2 ? 1 : 2], opacity: tw * (dark ? 0.8 : 0.7), filter: 'blur(0.5px)' }} />;
        })}
      {/* 四角轻微压暗，聚焦画面中心 */}
      <AbsoluteFill style={{ background: 'radial-gradient(ellipse at center, transparent 55%, rgba(30,20,60,.10) 100%)' }} />
    </AbsoluteFill>
  );
};

// ───────── 卡点字幕：逐块蹦出，高亮色块像马克笔一样扫出来 ─────────

export type CaptionChunk = { text: string; at: number; hl?: string; newLine?: boolean };

export const Caption: React.FC<{ chunks: CaptionChunk[]; size?: number; align?: 'left' | 'center'; dark?: boolean; style?: React.CSSProperties }> = ({ chunks, size = 92, align = 'left', dark, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const lines: CaptionChunk[][] = [];
  chunks.forEach((c, i) => {
    if (i === 0 || c.newLine) lines.push([c]);
    else lines[lines.length - 1].push(c);
  });
  return (
    <div style={{ fontFamily: FONT, fontWeight: 600, fontSize: size, lineHeight: 1.22, color: dark ? '#fff' : '#0b0b12', textAlign: align, letterSpacing: 1, ...style }}>
      {lines.map((line, li) => (
        <div key={li} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: align === 'center' ? 'center' : 'flex-start', gap: size * 0.12, marginBottom: size * 0.14 }}>
          {line.map((c, ci) => {
            const s = spring({ frame: frame - c.at, fps, config: { damping: 9, stiffness: 210, mass: 0.7 } });
            if (frame < c.at) return <span key={ci} style={{ opacity: 0 }}>{c.text}</span>;
            const rot = (1 - s) * (ci % 2 ? 8 : -8);
            const sweep = ease(frame, c.at + 2, c.at + 9);
            return (
              <span
                key={ci}
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  transform: `translateY(${(1 - s) * size * 0.6}px) scale(${0.4 + s * 0.6}) rotate(${rot}deg)`,
                  opacity: Math.min(1, s * 2),
                  padding: c.hl ? `0 ${size * 0.16}px` : 0,
                  color: c.hl ? (sweep > 0.5 ? '#fff' : c.hl) : undefined,
                  textShadow: dark ? '0 4px 18px rgba(0,0,0,.25)' : '0 2px 0 rgba(255,255,255,.6)',
                }}
              >
                {c.hl && (
                  <span
                    style={{
                      position: 'absolute',
                      inset: `${size * 0.02}px 0`,
                      background: c.hl,
                      borderRadius: size * 0.2,
                      transform: `scaleX(${sweep}) rotate(-1.2deg)`,
                      transformOrigin: '0 50%',
                      boxShadow: `0 ${size * 0.08}px 0 rgba(0,0,0,.14)`,
                      zIndex: -1,
                    }}
                  />
                )}
                <span style={{ position: 'relative' }}>{c.text}</span>
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
};

// ───────── 贴纸 ─────────

export const Sticker: React.FC<{ at: number; until?: number; children: React.ReactNode; color?: string; rotate?: number; style?: React.CSSProperties; size?: number }> = ({ at, until, children, color = '#FFD43B', rotate = -6, style, size = 34 }) => {
  const frame = useCurrentFrame();
  const s = usePop(at, 8, 220) * (until === undefined ? 1 : 1 - ease(frame, until - 5, until));
  if (frame < at || (until !== undefined && frame >= until)) return null;
  const wiggle = Math.sin((frame - at) / 4) * 2.5 * Math.exp(-(frame - at) / 30);
  const bob = Math.sin((frame - at) / 18) * 4;
  return (
    <div style={{ position: 'absolute', transform: `translateY(${bob}px) scale(${s}) rotate(${rotate + wiggle}deg)`, background: color, color: color === '#FFD43B' ? '#111' : '#fff', fontFamily: FONT, fontWeight: 600, fontSize: size, padding: `${size * 0.3}px ${size * 0.55}px`, borderRadius: size * 0.6, border: '4px solid #fff', boxShadow: '0 12px 26px rgba(0,0,0,.2), 0 2px 0 rgba(0,0,0,.08)', whiteSpace: 'nowrap', ...style }}>
      {children}
    </div>
  );
};

// ───────── 聊天窗口 ─────────

export type Msg =
  | { kind: 'me' | 'bot'; text: string; at: number; from?: PersonaKey; quote?: string; big?: boolean }
  | { kind: 'typing'; at: number; until: number; from?: PersonaKey }
  | { kind: 'thought'; text: string; at: number; seconds?: string }
  | { kind: 'tip'; text: string; at: number }
  | { kind: 'custom'; at: number; height: number; node: React.ReactNode };

const FS = 27; // 气泡字号
const LINE = 40;
const CHARS = 17;

function msgHeight(m: Msg, group: boolean): number {
  switch (m.kind) {
    case 'me':
    case 'bot': {
      const lines = Math.ceil(m.text.length / CHARS);
      return (m.big ? 80 : lines * LINE + 30) + (group && m.kind === 'bot' ? 30 : 0) + (m.quote ? 54 : 0) + 16;
    }
    case 'typing':
      return 70;
    case 'thought':
      return Math.ceil(m.text.length / 22) * 36 + 84;
    case 'tip':
      return 50;
    case 'custom':
      return m.height + 16;
  }
}

const Bubble: React.FC<{ m: Extract<Msg, { kind: 'me' | 'bot' }>; accent: string; group: boolean }> = ({ m, accent, group }) => {
  const frame = useCurrentFrame();
  const s = usePop(m.at, 10, 200);
  const me = m.kind === 'me';
  const from = m.from ? PERSONAS[m.from] : null;
  // 自己的消息从输入栏升上来；对方的消息从左侧弹出
  const rise = me ? (1 - s) * 70 : (1 - s) * 18;
  const tilt = me ? 0 : (1 - s) * -6;
  const glow = me ? 0 : Math.exp(-Math.max(0, frame - m.at) / 10);
  return (
    <div style={{ display: 'flex', flexDirection: me ? 'row-reverse' : 'row', alignItems: 'flex-end', gap: 12 }}>
      {!me && group && from && <Mascot persona={m.from!} size={46} squash={glow * 0.6} />}
      <div style={{ maxWidth: 520, transform: `translateY(${rise}px) scale(${0.55 + s * 0.45}) rotate(${tilt}deg)`, opacity: Math.min(1, s * 2.2), transformOrigin: me ? '100% 100%' : '0% 100%' }}>
        {!me && group && from && <div style={{ fontSize: 20, color: from.color, fontWeight: 600, margin: '0 0 6px 6px' }}>{from.name}</div>}
        <div
          style={{
            background: me ? `linear-gradient(180deg, #26262e, ${INK})` : '#F2F2F6',
            color: me ? '#fff' : INK,
            padding: m.big ? '14px 34px' : '14px 22px',
            borderRadius: 26,
            borderBottomRightRadius: me ? 8 : 26,
            borderBottomLeftRadius: me ? 26 : 8,
            fontSize: m.big ? 46 : FS,
            fontWeight: m.big ? 600 : 400,
            lineHeight: `${LINE}px`,
            boxShadow: me ? '0 6px 14px rgba(0,0,0,.18)' : `0 0 0 ${glow * 3}px ${accent}40, 0 2px 4px rgba(0,0,0,.04)`,
          }}
        >
          {m.quote && <div style={{ fontSize: 19, lineHeight: '26px', color: '#777', background: '#fff', borderLeft: `4px solid ${PERSONAS.xiayou.color}`, padding: '6px 12px', borderRadius: 8, marginBottom: 10 }}>{m.quote}</div>}
          {m.text}
        </div>
      </div>
    </div>
  );
};

const Dots: React.FC<{ color: string; size?: number }> = ({ color, size = 13 }) => {
  const frame = useCurrentFrame();
  return (
    <span style={{ display: 'inline-flex', gap: size * 0.6, alignItems: 'center' }}>
      {[0, 1, 2].map((i) => {
        const v = Math.max(0, Math.sin((frame - i * 4) / 3.2));
        return <span key={i} style={{ width: size, height: size, borderRadius: size, background: color, opacity: 0.35 + 0.65 * v, transform: `translateY(${-v * size * 0.45}px)` }} />;
      })}
    </span>
  );
};

const Thought: React.FC<{ m: Extract<Msg, { kind: 'thought' }>; accent: string }> = ({ m, accent }) => {
  const frame = useCurrentFrame();
  const s = usePop(m.at, 12, 160);
  const shown = Math.floor(interpolate(frame, [m.at + 4, m.at + 4 + m.text.length * 1.1], [0, m.text.length], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }));
  return (
    <div style={{ transform: `scale(${0.6 + s * 0.4})`, opacity: Math.min(1, s * 2), transformOrigin: '0% 0%', maxWidth: 600 }}>
      {/* 与应用一致的「偷听心声」折叠条 */}
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 19, color: accent, fontWeight: 600, background: `${accent}14`, border: `1.5px solid ${accent}40`, padding: '5px 14px', borderRadius: 16, marginBottom: 8 }}>
        ✦ 偷听了 TA 的心声 · {m.seconds ?? '0.8'} 秒 <span style={{ transform: 'rotate(180deg)', display: 'inline-block' }}>⌄</span>
      </div>
      <div style={{ borderLeft: `4px solid ${accent}`, background: `${accent}0d`, borderRadius: '4px 18px 18px 4px', padding: '10px 18px', fontSize: 24, lineHeight: '36px', color: '#4a4a55', fontStyle: 'italic' }}>
        {m.text.slice(0, shown)}
        {shown < m.text.length && <span style={{ color: accent, opacity: frame % 10 < 5 ? 1 : 0.2 }}>▍</span>}
      </div>
    </div>
  );
};

/** 输入栏：自己的消息先在这里一个字一个字打出来，再「发送」升成气泡 */
const Composer: React.FC<{ persona: PersonaKey; messages: Msg[]; title: string }> = ({ persona, messages, title }) => {
  const frame = useCurrentFrame();
  const accent = PERSONAS[persona].color === '#0A0A0C' ? '#3b3b44' : PERSONAS[persona].color;
  let draft = '';
  let sendFlash = 0;
  for (const m of messages) {
    if (m.kind !== 'me' || m.at < 0) continue;
    const dur = Math.min(22, Math.max(10, m.text.length * 1.4));
    if (frame >= m.at - dur && frame < m.at) {
      const n = Math.ceil(interpolate(frame, [m.at - dur, m.at - 3], [0, m.text.length], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }));
      draft = m.text.slice(0, n);
    }
    if (frame >= m.at) sendFlash = Math.max(sendFlash, Math.exp(-(frame - m.at) / 5));
  }
  const caret = frame % 16 < 8;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '0 22px 22px', padding: '10px 10px 10px 16px', borderRadius: 30, background: '#fff', boxShadow: '0 0 0 1.5px #ececf1, 0 6px 16px rgba(0,0,0,.05)' }}>
      <div style={{ width: 40, height: 40, borderRadius: 20, border: '2px solid #e2e2e8', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#999', fontSize: 28, lineHeight: 1 }}>+</div>
      <div style={{ flex: 1, fontSize: 24, color: draft ? INK : '#b5b5bd', whiteSpace: 'nowrap', overflow: 'hidden' }}>
        {draft || `给 ${title} 发消息…`}
        {draft && <span style={{ color: accent, opacity: caret ? 1 : 0 }}>|</span>}
      </div>
      <div style={{ width: 52, height: 52, borderRadius: 26, background: draft || sendFlash > 0.05 ? accent : '#ececf1', display: 'flex', alignItems: 'center', justifyContent: 'center', transform: `scale(${1 + sendFlash * 0.25})`, boxShadow: sendFlash > 0.05 ? `0 0 0 ${sendFlash * 12}px ${accent}30` : undefined }}>
        <svg width="22" height="22" viewBox="0 0 24 24">
          <path d="M12 19V5M5 12l7-7 7 7" stroke={draft || sendFlash > 0.05 ? '#fff' : '#aaa'} strokeWidth="2.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </div>
  );
};

export const ChatCard: React.FC<{
  persona: PersonaKey;
  title?: string;
  status?: string;
  headerRight?: React.ReactNode;
  messages: Msg[];
  enterAt?: number;
  height?: number;
  group?: boolean;
  mood?: MascotMood;
}> = ({ persona, title, status = '在线', headerRight, messages, enterAt = 0, height = 800, group = false, mood }) => {
  const frame = useCurrentFrame();
  const enter = usePop(enterAt, 14, 120);
  const p = PERSONAS[persona];
  const pulse = useBeatPulse();
  const visible = messages.filter((m) => frame >= m.at && !(m.kind === 'typing' && frame >= m.until));
  const tilt = interpolate(frame - enterAt, [0, 240], [-9, -3], { extrapolateRight: 'clamp' });
  const float = Math.sin(frame / 22) * 6;
  // 最新一条对方消息出现时，标题栏团子看向它
  const lastBot = [...visible].reverse().find((m) => m.kind === 'bot' || m.kind === 'thought');
  const lookDown = lastBot ? Math.exp(-(frame - lastBot.at) / 18) : 0;
  const typingNow = status.includes('…');
  const gloss = ease(frame, enterAt + 4, enterAt + 22);
  const name = title ?? p.name;
  return (
    <div style={{ width: 760, height, transform: `perspective(1800px) translateY(${(1 - enter) * 260 + float}px) rotateY(${tilt}deg) rotateX(3deg) scale(${0.85 + enter * 0.15})`, opacity: Math.min(1, enter * 1.6), fontFamily: FONT }}>
      <div style={{ position: 'relative', width: '100%', height: '100%', background: '#fff', borderRadius: 44, boxShadow: '0 2px 0 rgba(255,255,255,.8) inset, 0 50px 100px rgba(40,20,80,.22), 0 18px 36px rgba(40,20,80,.12), 0 0 0 1px rgba(0,0,0,.04)', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        {/* 标题栏 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '24px 30px 18px', borderBottom: '1px solid #f0f0f3', background: 'linear-gradient(180deg,#fff,#fbfbfd)' }}>
          <Mascot persona={persona} size={64} squash={pulse * 0.5} mood={mood} online look={[lookDown * 0.6, lookDown]} />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 30, fontWeight: 600, color: '#111' }}>{name}</div>
            <div style={{ fontSize: 20, color: typingNow ? p.color === '#0A0A0C' ? '#666' : p.color : '#22A85A', marginTop: 2, height: 28, display: 'flex', alignItems: 'center', gap: 8 }}>
              {typingNow && <Dots color={p.color === '#0A0A0C' ? '#666' : p.color} size={7} />}
              {status}
            </div>
          </div>
          {headerRight}
        </div>
        {/* 消息区：底部对齐，新消息把旧消息顶上去 */}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', padding: '0 28px 14px' }}>
          {visible.map((m, i) => {
            const h = msgHeight(m, group);
            const grow = interpolate(frame - m.at, [0, 7], [0, h], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) });
            return (
              <div key={i} style={{ height: grow, flexShrink: 0, overflow: 'visible', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', paddingBottom: 16 }}>
                {(m.kind === 'me' || m.kind === 'bot') && <Bubble m={{ ...m, from: m.from ?? persona }} accent={p.color} group={group} />}
                {m.kind === 'typing' && (
                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12 }}>
                    {group && m.from && <Mascot persona={m.from} size={46} />}
                    <div style={{ background: '#F2F2F6', padding: '20px 24px', borderRadius: 26, borderBottomLeftRadius: 8 }}>
                      <Dots color={PERSONAS[m.from ?? persona].color} />
                    </div>
                  </div>
                )}
                {m.kind === 'thought' && <Thought m={m} accent={p.color} />}
                {m.kind === 'tip' && <div style={{ alignSelf: 'center', fontSize: 19, color: '#9a9aa3', background: '#f4f4f7', padding: '5px 16px', borderRadius: 14 }}>{m.text}</div>}
                {m.kind === 'custom' && m.node}
              </div>
            );
          })}
        </div>
        <Composer persona={persona} messages={messages} title={name} />
        {/* 入场时一道高光扫过窗口 */}
        <div style={{ position: 'absolute', top: 0, bottom: 0, width: 160, left: interpolate(gloss, [0, 1], [-200, 900]), background: 'linear-gradient(100deg, transparent, rgba(255,255,255,.55), transparent)', transform: 'skewX(-18deg)', opacity: gloss < 1 ? 1 : 0 }} />
      </div>
    </div>
  );
};

/** 标题栏右侧的好感度（数字滚动变化） */
export const Heart: React.FC<{ value: number; changedAt?: number; from?: number; flash?: number; color: string }> = ({ value, changedAt, from, flash = 0, color }) => {
  const frame = useCurrentFrame();
  const shown = changedAt !== undefined && from !== undefined ? interpolate(frame, [changedAt, changedAt + 10], [from, value], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) : value;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 26, fontWeight: 600, color, background: `${color}14`, padding: '8px 16px', borderRadius: 20, transform: `scale(${1 + flash * 0.25})` }}>
      ♥ {Math.round(shown)}%
    </div>
  );
};

/** 每段开头的镜头冲击 + 整段缓慢推近，画面始终有一点呼吸感 */
export function usePunchIn(): React.CSSProperties {
  const frame = useCurrentFrame();
  const t = ease(frame, 0, 14);
  const drift = interpolate(frame, [0, 200], [0, 0.03], { extrapolateRight: 'clamp' });
  return { transform: `scale(${1.08 - 0.08 * t + drift}) rotate(${(1 - t) * -1.5}deg)` };
}

// ───────── 品牌 logo：角色风车（与应用启动动画同款） ─────────

/** 风车槽位（相对 150×150 标志框）：左上、右上、右下、左下 */
const SLOTS: Array<[number, number]> = [
  [46.3, 36.3],
  [113.7, 46.3],
  [103.7, 113.7],
  [36.3, 103.7],
];
const CREW: PersonaKey[] = ['luxi', 'xiayou', 'shenzhi', 'chenye'];

/**
 * at：开始帧。时间轴（帧）：0–14 四个角色从四角飞入并旋转；14–30 风车回旋落定；
 * 24 主 bot 圆心弹出；32 睁眼；之后每个字母按半拍依次落下。
 */
export const BrandLogo: React.FC<{ at: number; size: number; wordmarkAt?: number; letterGap?: number; vertical?: boolean }> = ({ at, size, wordmarkAt, letterGap = 4 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame - at;
  const k = size / 150;
  const piece = 64 * k; // 应用里是 57.6；视频里放大一点让风车更紧凑
  const spin = interpolate(t, [10, 30, 36, 42], [-300, 8, -2, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) });
  const hub = spring({ frame: t - 24, fps, config: { damping: 8, stiffness: 200 } });
  const eyes = spring({ frame: t - 32, fps, config: { damping: 10, stiffness: 220 } });
  const blink = t > 60 && t % 80 > 75;
  const ripple = interpolate(t, [26, 50], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const word = 'PersonaBot'.split('');
  const wAt = wordmarkAt ?? at + 34;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', fontFamily: FONT }}>
      <div style={{ position: 'relative', width: size, height: size }}>
        {/* 落定时的一圈涟漪 */}
        <div style={{ position: 'absolute', left: '50%', top: '50%', width: size * 1.6, height: size * 1.6, marginLeft: -size * 0.8, marginTop: -size * 0.8, borderRadius: '50%', border: `${3 * k}px solid rgba(139,92,246,.4)`, transform: `scale(${0.3 + ripple * 0.9})`, opacity: ripple > 0 ? 1 - ripple : 0 }} />
        <div style={{ position: 'absolute', inset: 0, transform: `rotate(${spin}deg)` }}>
          {CREW.map((p, i) => {
            const [sx, sy] = SLOTS[i];
            // 飞入：从画面四角（-135° 起每 90° 一个方向）沿弧线进来
            const fly = interpolate(t, [i * 2, 14 + i * 2], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) });
            const ang = ((-135 + i * 90) * Math.PI) / 180;
            const dx = Math.cos(ang) * size * 4 * fly;
            const dy = Math.sin(ang) * size * 4 * fly;
            return (
              <div key={p} style={{ position: 'absolute', left: sx * k - piece / 2 + dx, top: sy * k - piece / 2 + dy, width: piece, height: piece, transform: `rotate(${-spin + fly * 540}deg) scale(${1 - fly * 0.3})` }}>
                <Mascot persona={p} size={piece} shadow={false} mood={t > 34 ? 'normal' : 'wide'} blinkSeed={i + 3} />
              </div>
            );
          })}
        </div>
        {/* 中心：主 bot */}
        <div style={{ position: 'absolute', left: '50%', top: '50%', width: 37.5 * k, height: 37.5 * k, marginLeft: -18.75 * k, marginTop: -18.75 * k, borderRadius: '50%', background: '#0A0A0C', transform: `scale(${hub})`, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4.2 * k }}>
          {[0, 1].map((e) => (
            <div key={e} style={{ width: 3.4 * k, height: (blink ? 1 : 7.5) * k * eyes, borderRadius: 3 * k, background: '#fff' }} />
          ))}
        </div>
      </div>
      <div style={{ display: 'flex', marginTop: size * 0.12, fontSize: size * 0.36, fontWeight: 700, letterSpacing: 1, color: '#0b0b12' }}>
        {word.map((ch, i) => {
          const s = spring({ frame: frame - wAt - i * letterGap, fps, config: { damping: 10, stiffness: 190 } });
          const settle = ease(frame, wAt + i * letterGap + 6, wAt + i * letterGap + 18);
          const c = PERSONAS[CREW[i % 4]].color;
          return (
            <span key={i} style={{ display: 'inline-block', transform: `translateY(${(1 - s) * -size * 0.4}px) scale(${0.3 + s * 0.7})`, opacity: Math.min(1, s * 2), color: settle < 1 ? c : '#0b0b12', transition: 'none' }}>
              {ch}
            </span>
          );
        })}
      </div>
    </div>
  );
};
