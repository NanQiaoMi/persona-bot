/**
 * 10 个段落的动画。时间一律用 b(拍) 表示，相对本段开头；段落长度见 beat.ts。
 */
import React from 'react';
import { AbsoluteFill, Audio, Easing, Img, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { b, BAR } from './beat';
import {
  Background,
  BrandLogo,
  Caption,
  ChatCard,
  ease,
  FONT,
  Heart,
  INK,
  Mascot,
  PERSONAS,
  Sticker,
  useBeatPulse,
  useLayout,
  usePop,
  usePunchIn,
  type CaptionChunk,
  type Msg,
  type PersonaKey,
} from './kit';

// ───────── 版式：横版左字幕右窗口，竖版上字幕下窗口 ─────────

const Stage: React.FC<{
  colors: [string, string, string];
  caption: CaptionChunk[];
  card: React.ReactNode;
  extra?: React.ReactNode;
  sounds?: Array<{ at: number; kind: 'pop' | 'ding' | 'whoosh' }>;
}> = ({ colors, caption, card, extra, sounds = [] }) => {
  const { vertical } = useLayout();
  const punch = usePunchIn();
  return (
    <AbsoluteFill>
      <Background colors={colors} />
      <AbsoluteFill style={punch}>
        {vertical ? (
          <>
            <div style={{ position: 'absolute', top: 170, left: 60, right: 60 }}>
              <Caption chunks={caption} size={96} align="center" />
            </div>
            <div style={{ position: 'absolute', left: '50%', top: 1180, transform: 'translate(-50%, -50%) scale(1.24)' }}>{card}</div>
          </>
        ) : (
          <>
            <div style={{ position: 'absolute', left: 110, top: 0, bottom: 0, width: 800, display: 'flex', alignItems: 'center' }}>
              <Caption chunks={caption} size={100} />
            </div>
            <div style={{ position: 'absolute', right: 130, top: '50%', transform: 'translateY(-50%)' }}>{card}</div>
          </>
        )}
        {extra}
      </AbsoluteFill>
      <Sfx cues={sounds} />
    </AbsoluteFill>
  );
};

const Sfx: React.FC<{ cues: Array<{ at: number; kind: 'pop' | 'ding' | 'whoosh' }> }> = ({ cues }) => (
  <>
    {cues.map((c, i) => (
      <Sequence key={i} from={c.at} durationInFrames={30}>
        <Audio src={staticFile(`sfx/${c.kind}.wav`)} volume={c.kind === 'pop' ? 0.35 : c.kind === 'ding' ? 0.45 : 0.3} />
      </Sequence>
    ))}
  </>
);

/** 消息里的弹出时间 → 气泡音效 */
const popsFor = (msgs: Msg[]) => msgs.filter((m) => m.kind === 'me' || m.kind === 'bot').map((m) => ({ at: m.at, kind: 'pop' as const }));

/** 卡片相对舞台的贴纸定位（横竖版各一套坐标） */
function useStickerPos(h: [number, number], v: [number, number]): React.CSSProperties {
  const { vertical } = useLayout();
  const [x, y] = vertical ? v : h;
  return { left: x, top: y };
}

// ───────── 1. 开场：凌晨两点的消息 ─────────

export const Hook: React.FC = () => {
  const frame = useCurrentFrame();
  const { vertical } = useLayout();
  const notes = [
    { text: '在？', at: b(0.5) },
    { text: '上号。', at: b(1.7) },
    { text: '我才没等你，就等了十分钟而已', at: b(2.9) },
  ];
  // 每条通知到达时手机震一下
  const lastNote = [...notes].reverse().find((n) => frame >= n.at);
  const buzz = lastNote ? Math.exp(-(frame - lastNote.at) / 5) : 0;
  const shake = Math.sin(frame * 2.6) * 10 * buzz;
  // 最后一小节：镜头冲进手机屏幕，白闪接团子登场
  const push = interpolate(frame, [b(9), b(12)], [1, 2.6], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.in(Easing.cubic) });
  const flash = interpolate(frame, [b(11.2), b(12)], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const phoneIn = usePopSafe(0);
  const peek = usePopSafe(b(0.5));
  const phone = (
    <div style={{ position: 'relative', transform: `translateX(${shake}px) translateY(${(1 - phoneIn) * 300}px) rotate(${shake * 0.15 - 4}deg)` }}>
      {/* 震动波纹 */}
      {[-1, 1].map((side) => (
        <div key={side} style={{ position: 'absolute', top: 360, [side < 0 ? 'left' : 'right']: -70, display: 'flex', gap: 10, flexDirection: side < 0 ? 'row' : 'row-reverse', opacity: buzz }}>
          {[0, 1].map((k) => (
            <div key={k} style={{ width: 20 + k * 14, height: 90 + k * 50, borderRadius: '50%', border: '5px solid rgba(255,255,255,.9)', borderLeftColor: side < 0 ? 'rgba(255,255,255,.9)' : 'transparent', borderRightColor: side > 0 ? 'rgba(255,255,255,.9)' : 'transparent', borderTopColor: 'transparent', borderBottomColor: 'transparent', marginTop: -k * 25 }} />
          ))}
        </div>
      ))}
      <div style={{ position: 'relative', zIndex: 1, width: 470, height: 930, borderRadius: 74, background: '#fff', padding: 14, boxShadow: '0 50px 100px rgba(40,10,90,.45), inset 0 0 0 2px #eee' }}>
        <div style={{ position: 'relative', width: '100%', height: '100%', borderRadius: 62, overflow: 'hidden', background: 'linear-gradient(170deg, #fbf8ff 0%, #efe6ff 55%, #ffe6f3 100%)' }}>
          <div style={{ position: 'absolute', left: '50%', top: 18, width: 130, height: 36, marginLeft: -65, borderRadius: 20, background: INK }} />
          <div style={{ position: 'absolute', top: 92, width: '100%', textAlign: 'center', color: '#6d4dff' }}>
            <div style={{ fontSize: 26, fontWeight: 500, opacity: 0.7 }}>11 月 27 日 星期五</div>
            <div style={{ fontSize: 132, fontWeight: 300, letterSpacing: 2, lineHeight: 1.05 }}>02:00</div>
          </div>
          <div style={{ position: 'absolute', top: 330, left: 18, right: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {notes.map((n, i) => {
              const s = usePopSafe(n.at);
              return (
                <div key={i} style={{ opacity: Math.min(1, s * 1.6), transform: `translateY(${(1 - s) * -60}px) scale(${0.85 + s * 0.15})`, display: 'flex', alignItems: 'center', gap: 14, padding: '16px 18px', borderRadius: 28, background: 'rgba(255,255,255,.92)', boxShadow: '0 10px 24px rgba(90,50,180,.14)' }}>
                  <Mascot persona="xiayou" size={54} shadow={false} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 19, color: '#999' }}>
                      <span style={{ color: INK, fontWeight: 600 }}>夏柚</span>
                      <span>刚刚</span>
                    </div>
                    <div style={{ fontSize: 24, color: INK, marginTop: 2, lineHeight: 1.35 }}>{n.text}</div>
                  </div>
                </div>
              );
            })}
          </div>
          <div style={{ position: 'absolute', bottom: 16, left: '50%', width: 150, height: 6, marginLeft: -75, borderRadius: 3, background: 'rgba(0,0,0,.25)' }} />
        </div>
      </div>
      {/* 夏柚趴在手机左下角，跟着每条通知蹦一下 */}
      <div style={{ position: 'absolute', left: -110, bottom: 40, zIndex: 2, transform: `translateY(${(1 - peek) * 260}px) rotate(${-10 + buzz * 8}deg) scale(${peek})` }}>
        <Mascot persona="xiayou" size={210} squash={buzz} mood="wide" outline look={[0.8, -0.6]} />
      </div>
      <Sticker at={b(3.6)} color="#FFD43B" rotate={-8} size={36} style={{ left: -150, bottom: 260, zIndex: 3 }}>快上号！</Sticker>
    </div>
  );
  return (
    <AbsoluteFill style={{ fontFamily: FONT }}>
      <Background colors={['#6c4bff', '#ff7cc8', '#46c8ff']} dark />
      <NightSky />
      <AbsoluteFill style={{ transform: `scale(${push})`, transformOrigin: vertical ? '50% 66%' : '70% 50%' }}>
        {vertical ? (
          <>
            <div style={{ position: 'absolute', top: 150, left: 60, right: 60 }}>
              <Caption dark align="center" size={100} chunks={HOOK_CAPTION} />
            </div>
            <div style={{ position: 'absolute', left: '50%', top: 1270, transform: 'translate(-50%, -50%) scale(0.98)' }}>{phone}</div>
          </>
        ) : (
          <>
            <div style={{ position: 'absolute', left: 120, top: 0, bottom: 0, width: 820, display: 'flex', alignItems: 'center' }}>
              <Caption dark size={108} chunks={HOOK_CAPTION} />
            </div>
            <div style={{ position: 'absolute', left: 1340, top: '50%', transform: 'translate(-50%, -50%) scale(0.98)' }}>{phone}</div>
          </>
        )}
      </AbsoluteFill>
      <Sfx cues={notes.map((n) => ({ at: n.at, kind: 'ding' as const }))} />
      <div style={{ position: 'absolute', inset: 0, background: '#fff', opacity: flash }} />
    </AbsoluteFill>
  );
};

const HOOK_CAPTION: CaptionChunk[] = [
  { text: '凌晨两点', at: b(4.5) },
  { text: '我的 AI', at: b(5.5), newLine: true },
  { text: '在催我打游戏', at: b(6.5), hl: INK, newLine: true },
];

/** 明亮的夜空：弯月 + 闪烁的四芒星 */
const NightSky: React.FC = () => {
  const frame = useCurrentFrame();
  const { W, H, vertical } = useLayout();
  const stars = [
    [0.08, 0.12, 30], [0.3, 0.08, 18], [0.55, 0.16, 24], [0.92, 0.1, 34], [0.86, 0.42, 20],
    [0.05, 0.62, 22], [0.42, 0.88, 26], [0.95, 0.85, 18], [0.66, 0.66, 14], [0.2, 0.4, 14],
  ];
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      <div style={{ position: 'absolute', left: vertical ? W * 0.72 : W * 0.06, top: vertical ? H * 0.04 : H * 0.07, width: 120, height: 120, borderRadius: '50%', boxShadow: '-26px 14px 0 0 #fff4c2', transform: `rotate(${Math.sin(frame / 40) * 6}deg)`, filter: 'drop-shadow(0 0 24px rgba(255,240,180,.7))' }} />
      {stars.map(([x, y, s], i) => {
        const tw = 0.4 + 0.6 * Math.abs(Math.sin(frame / (9 + i) + i));
        return (
          <svg key={i} width={s} height={s} viewBox="0 0 24 24" style={{ position: 'absolute', left: W * x, top: H * y, opacity: tw, transform: `scale(${0.7 + tw * 0.4}) rotate(${frame + i * 20}deg)` }}>
            <path d="M12 0 C13 8 16 11 24 12 C16 13 13 16 12 24 C11 16 8 13 0 12 C8 11 11 8 12 0Z" fill="#fff" />
          </svg>
        );
      })}
    </AbsoluteFill>
  );
};

/** hooks 不能放在 map 里按条件调用；这里固定调用次数，所以安全 */
function usePopSafe(at: number) {
  return usePop(at, 11, 180);
}

// ───────── 2. 团子登场 ─────────

const CAST: PersonaKey[] = ['chenye', 'xiayou', 'master', 'luxi', 'shenzhi'];

export const Logo: React.FC = () => {
  const frame = useCurrentFrame();
  const { vertical, W, H } = useLayout();
  const pulse = useBeatPulse();
  const flash = 1 - ease(frame, 0, 10);
  const size = vertical ? 170 : 190;
  const gap = vertical ? 30 : 60;
  return (
    <AbsoluteFill style={{ fontFamily: FONT }}>
      <Background colors={['#fff7ec', '#ffd7f0', '#d6f5ff']} />
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', flexDirection: 'column' }}>
        <div style={{ display: 'flex', gap, alignItems: 'flex-end' }}>
          {CAST.map((k, i) => {
            const s = usePopSafe(i * 2);
            const fromX = (i - 2) * W * 0.5;
            const fromY = (i % 2 ? -1 : 1) * H * 0.6;
            const hop = Math.max(0, Math.sin(((frame - i * 3) / 15) * Math.PI)) * 26 * ease(frame, b(1), b(2));
            return (
              <div key={k} style={{ transform: `translate(${(1 - s) * fromX}px, ${(1 - s) * fromY - hop}px) rotate(${(1 - s) * 360}deg)`, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
                <Mascot persona={k} size={k === 'master' ? size * 1.25 : size} squash={pulse * 0.7} blinkSeed={i} mood={frame > b(4) && i % 2 === 0 ? 'happy' : 'normal'} />
                <div style={{ fontSize: vertical ? 34 : 36, fontWeight: 600, color: PERSONAS[k].color, opacity: ease(frame, b(4) + i * 3, b(4) + i * 3 + 8), transform: `translateY(${(1 - ease(frame, b(4) + i * 3, b(4) + i * 3 + 8)) * 20}px)` }}>{PERSONAS[k].name}</div>
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: 60, fontSize: vertical ? 120 : 140, fontWeight: 700, color: '#0b0b12', letterSpacing: 2, transform: `scale(${usePopSafe(b(2))})` }}>PersonaBot</div>
        <div style={{ marginTop: 10 }}>
          <Caption align="center" size={vertical ? 58 : 60} chunks={[{ text: '认识一下我的', at: b(5) }, { text: '赛博朋友们', at: b(5.5), hl: '#0b0b12' }]} />
        </div>
      </AbsoluteFill>
      <div style={{ position: 'absolute', inset: 0, background: '#fff', opacity: flash }} />
    </AbsoluteFill>
  );
};

// ───────── 3. 内心戏 ─────────

const XIAYOU_THINK: Msg[] = [
  { kind: 'me', text: '今天被老板骂了…', at: b(1) },
  { kind: 'typing', at: b(2), until: b(3) },
  { kind: 'thought', text: '谁敢欺负我的人？……不行，不能表现得太心疼，会被他笑的。', at: b(3), seconds: '3.0' },
  { kind: 'bot', text: '少来这套，说，哪句骂的', at: b(6) },
  { kind: 'bot', text: '我先声明我没在关心你啊', at: b(7) },
  { kind: 'bot', text: '上号！今晚我带你飞，输了算老板的', at: b(8) },
];

export const Think: React.FC = () => {
  const frame = useCurrentFrame();
  const c = PERSONAS.xiayou.color;
  return (
    <Stage
      colors={['#f4efff', '#d9c8ff', '#ffd9ec']}
      caption={[
        { text: '回你之前', at: b(1) },
        { text: '她会先在', at: b(2), newLine: true },
        { text: '心里嘀咕', at: b(3), hl: c, newLine: true },
        { text: '一句', at: b(3.5) },
      ]}
      card={<ChatCard persona="xiayou" messages={XIAYOU_THINK} status={frame >= b(2) && frame < b(6) ? '正在想…' : '在线'} headerRight={<Heart value={74} color={c} />} />}
      extra={<Sticker at={b(3.5)} color={c} rotate={8} style={useStickerPos([1570, 610], [740, 1010])}>内心戏 ✦</Sticker>}
      sounds={popsFor(XIAYOU_THINK)}
    />
  );
};

// ───────── 4. 生气与哄好（第一小节音乐骤停） ─────────

const XIAYOU_SULK: Msg[] = [
  { kind: 'bot', text: '上号！今晚我带你飞，输了算老板的', at: -100 },
  { kind: 'me', text: '懒得理你', at: b(0) },
  { kind: 'bot', text: '哦。', at: b(2), big: true },
  { kind: 'me', text: '对不起嘛，请你喝奶茶', at: b(4.5) },
  { kind: 'typing', at: b(5.2), until: b(6) },
  { kind: 'bot', text: '……就一杯？', at: b(6) },
  { kind: 'bot', text: '大杯，三分糖，加椰果', at: b(7) },
  { kind: 'bot', text: '那勉为其难原谅你一把', at: b(8) },
];

export const Sulk: React.FC = () => {
  const frame = useCurrentFrame();
  const c = PERSONAS.xiayou.color;
  const heart = frame < b(2) ? 74 : frame < b(8) ? 71 : 72;
  const heartFlash = Math.max(frame >= b(2) ? Math.exp(-(frame - b(2)) / 6) : 0, frame >= b(8) ? Math.exp(-(frame - b(8)) / 6) : 0);
  const mood = frame >= b(2) && frame < b(8) ? 'flat' : frame >= b(8) ? 'happy' : 'normal';
  const status = frame >= b(8) ? '气消了一半' : frame >= b(2) ? '生闷气中' : '在线';
  // 「哦。」那一刻画面去饱和
  const grey = frame >= b(2) && frame < b(4.5) ? 1 - ease(frame, b(3.5), b(4.5)) : 0;
  return (
    <AbsoluteFill style={{ filter: `grayscale(${grey})` }}>
      <Stage
        colors={['#f4efff', '#d9c8ff', '#c9e4ff']}
        caption={[
          { text: '踩到雷', at: b(0) },
          { text: '她真会生气', at: b(2), hl: '#3a3a44', newLine: true },
          { text: '也', at: b(6), newLine: true },
          { text: '哄得好', at: b(6.5), hl: c },
        ]}
        card={<ChatCard persona="xiayou" messages={XIAYOU_SULK} status={status} mood={mood as 'flat' | 'happy' | 'normal'} headerRight={<Heart value={heart} from={frame < b(8) ? 74 : 71} changedAt={frame < b(8) ? b(2) : b(8)} flash={heartFlash} color={frame >= b(2) && frame < b(8) ? '#888' : c} />} />}
        extra={
          <>
            <Sticker at={b(2.5)} until={b(8.5)} color="#3a3a44" rotate={-8} style={useStickerPos([1480, 210], [640, 600])}>💢 好感 -3</Sticker>
            <Sticker at={b(5)} color="#c98a4b" rotate={6} size={40} style={useStickerPos([1560, 820], [760, 1640])}>🧋 奶茶攻势</Sticker>
            <Sticker at={b(8.5)} color={c} rotate={-4} style={useStickerPos([1480, 210], [640, 600])}>💜 好感 +1</Sticker>
          </>
        }
        sounds={popsFor(XIAYOU_SULK.filter((m) => m.at >= 0))}
      />
    </AbsoluteFill>
  );
};

// ───────── 5. 拍照 ─────────

const PendingDots: React.FC<{ at: number; until: number; color: string }> = ({ at, until, color }) => {
  const frame = useCurrentFrame();
  const t = frame - at;
  const out = ease(frame, until - 4, until);
  return (
    <div style={{ width: 400, height: 300, borderRadius: 26, background: '#f6f6f8', display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', padding: 26, gap: 8, opacity: 1 - out }}>
      {Array.from({ length: 96 }).map((_, i) => {
        const x = i % 12;
        const y = Math.floor(i / 12);
        const d = Math.hypot(x - 5.5, y - 3.5);
        const v = 0.25 + 0.75 * Math.max(0, Math.sin(t / 4 - d * 0.9));
        return <div key={i} style={{ width: 9, height: 9, borderRadius: 5, background: color, opacity: v, transform: `scale(${0.6 + v * 0.6})` }} />;
      })}
    </div>
  );
};

const PhotoReveal: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const s = usePop(at, 12, 140);
  const flash = frame >= at ? Math.exp(-(frame - at) / 4) : 0;
  if (frame < at) return null;
  return (
    <div style={{ width: 400, background: '#fff', padding: 14, paddingBottom: 46, borderRadius: 12, boxShadow: '0 20px 40px rgba(0,0,0,.25)', transform: `rotate(${(1 - s) * -14 - 3}deg) scale(${0.6 + s * 0.4})`, transformOrigin: '20% 80%', position: 'relative' }}>
      <Img src={staticFile('media/luxi-sunset.jpg')} style={{ width: '100%', height: 300, objectFit: 'cover', borderRadius: 6 }} />
      <div style={{ position: 'absolute', bottom: 12, left: 18, fontSize: 18, color: '#888' }}>鹿汐 · 海边栈道</div>
      <div style={{ position: 'absolute', inset: 0, background: '#fff', opacity: flash, borderRadius: 12 }} />
    </div>
  );
};

export const Photo: React.FC = () => {
  const c = PERSONAS.luxi.color;
  const msgs: Msg[] = [
    { kind: 'me', text: '你现在在哪呀', at: b(0.5) },
    { kind: 'bot', text: '在海边栈道，太阳快落下去了', at: b(1.5) },
    { kind: 'bot', text: '你看这束光', at: b(2.5) },
    { kind: 'custom', at: b(3), height: 340, node: <div style={{ position: 'relative', height: 340 }}><div style={{ position: 'absolute' }}><PendingDots at={b(3)} until={b(4.5)} color={c} /></div><div style={{ position: 'absolute' }}><PhotoReveal at={b(4.5)} /></div></div> },
  ];
  const frame = useCurrentFrame();
  return (
    <Stage
      colors={['#eafaf6', '#b8f0e2', '#ffe2c4']}
      caption={[
        { text: '还会顺手', at: b(1) },
        { text: '给你拍张照', at: b(2), hl: c, newLine: true },
      ]}
      card={<ChatCard persona="luxi" messages={msgs} status={frame >= b(3) && frame < b(4.5) ? '正在拍照…' : '在线'} height={800} />}
      extra={<Sticker at={b(5)} color="#ff8a3d" rotate={7} style={useStickerPos([1520, 860], [720, 1700])}>📷 现拍现发</Sticker>}
      sounds={[...popsFor(msgs), { at: b(4.5), kind: 'pop' }]}
    />
  );
};

// ───────── 6. 联网现查 ─────────

const SearchTrace: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const rows = ['巷口老灶牛油火锅 · 本周新开', '网红火锅旗舰店 · 排队两小时', '商场五楼自助火锅 · 人均 99'];
  return (
    <div style={{ border: '2px solid #e8e8ee', borderRadius: 22, padding: '14px 18px', width: 560, background: '#fbfbfd' }}>
      <div style={{ fontSize: 20, color: PERSONAS.chenye.color, fontWeight: 600, marginBottom: 8 }}>🌐 正在联网 · 搜了 3 条资料</div>
      {rows.map((r, i) => {
        const s = ease(frame, at + b(0.5) * (i + 1), at + b(0.5) * (i + 1) + 6);
        return (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 22, color: '#333', padding: '6px 0', opacity: s, transform: `translateX(${(1 - s) * 40}px)` }}>
            <span style={{ width: 28, height: 28, borderRadius: 8, background: '#f1f1f5', fontSize: 16, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{i + 1}</span>
            {r}
          </div>
        );
      })}
    </div>
  );
};

export const Search: React.FC = () => {
  const c = PERSONAS.chenye.color;
  const msgs: Msg[] = [
    { kind: 'me', text: '附近有啥新开的火锅', at: b(0.5) },
    { kind: 'custom', at: b(1.5), height: 190, node: <SearchTrace at={b(1.5)} /> },
    { kind: 'bot', text: '查了，三家新开的', at: b(4) },
    { kind: 'bot', text: '网红那家别去交智商税，排俩小时就那样', at: b(5) },
    { kind: 'bot', text: '巷口牛油锅底，烟火气拉满，走！', at: b(6) },
  ];
  return (
    <Stage
      colors={['#fff3ea', '#ffd2b0', '#ffe9a8']}
      caption={[
        { text: '不懂就', at: b(1) },
        { text: '现查', at: b(1.5), hl: c },
        { text: '嘴还挺损', at: b(5), hl: '#0b0b12', newLine: true },
      ]}
      card={<ChatCard persona="chenye" messages={msgs} status="在线" />}
      extra={<Sticker at={b(6.3)} color="#ff4d4f" rotate={-8} size={40} style={useStickerPos([1580, 840], [760, 1700])}>🔥 烟火气拉满</Sticker>}
      sounds={popsFor(msgs)}
    />
  );
};

// ───────── 7. 群聊抬杠 ─────────

export const Group: React.FC = () => {
  const msgs: Msg[] = [
    { kind: 'me', text: '@所有人 周末去哪玩', at: b(0.5) },
    { kind: 'bot', from: 'chenye', text: '吃！夜市走起，我请客（不是）', at: b(2) },
    { kind: 'bot', from: 'xiayou', text: '电玩城！陈野你投篮机输我三局还没还', at: b(3) },
    { kind: 'bot', from: 'luxi', text: '去海边吧，我想给你们拍合照', at: b(4.5) },
    { kind: 'bot', from: 'shenzhi', text: '都行呀，别玩太晚，周一还要上班', at: b(5.5) },
    { kind: 'bot', from: 'chenye', text: '那天是机器坏了！不服再比，输的请夜市', quote: '夏柚：陈野你投篮机输我三局还没还', at: b(7) },
    { kind: 'tip', text: '夏柚 拍了拍 陈野', at: b(8.5) },
  ];
  const frame = useCurrentFrame();
  const typingWho = frame < b(2) ? null : frame < b(3) ? '夏柚' : frame < b(4.5) ? '鹿汐' : frame < b(5.5) ? '沈知意' : frame < b(7) ? '陈野' : null;
  return (
    <Stage
      colors={['#f2f4ff', '#cfd8ff', '#ffd6e8']}
      caption={[
        { text: '拉个群', at: b(1) },
        { text: '他们还会', at: b(2), newLine: true },
        { text: '互相抬杠', at: b(3), hl: '#5b5bf5', newLine: true },
      ]}
      card={<ChatCard persona="master" title="周末搞事情（5）" group messages={msgs} status={typingWho ? `${typingWho} 正在输入…` : '5 人在线'} height={820} />}
      extra={<Sticker at={b(7.3)} color={PERSONAS.chenye.color} rotate={7} style={useStickerPos([1560, 250], [740, 640])}>不服再比！</Sticker>}
      sounds={popsFor(msgs)}
    />
  );
};

// ───────── 8. 一句话造朋友（展示五步蒸馏） ─────────

const DistillSteps: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const steps = ['心理画像', '语言指纹', '五层人格', '共同记忆', '大脑注入'];
  return (
    <div style={{ background: '#f7f7fa', borderRadius: 22, padding: '16px 20px', width: 600 }}>
      <div style={{ fontSize: 20, color: '#666', marginBottom: 12 }}>正在给 早早 捏人设…</div>
      <div style={{ display: 'flex', gap: 8 }}>
        {steps.map((s, i) => {
          const on = frame >= at + b(0.5) * i;
          const p = ease(frame, at + b(0.5) * i, at + b(0.5) * i + 6);
          return (
            <div key={s} style={{ flex: 1, textAlign: 'center', fontSize: 18, padding: '10px 0', borderRadius: 12, background: on ? PERSONAS.zaozao.color : '#e9e9ee', color: on ? '#fff' : '#999', transform: `scale(${0.9 + p * 0.1})`, fontWeight: 600 }}>
              {on ? '✓ ' : ''}
              {s}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const BotCard: React.FC<{ at: number }> = ({ at }) => {
  const s = usePop(at, 11, 170);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, border: '2px solid #ececf1', borderRadius: 22, padding: '14px 20px', width: 480, background: '#fff', transform: `scale(${s})`, transformOrigin: '0 100%' }}>
      <Mascot persona="zaozao" size={60} />
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: 24, fontWeight: 600 }}>新 Bot · 早早</div>
        <div style={{ fontSize: 19, color: '#888' }}>会催我早睡的室友</div>
      </div>
      <div style={{ fontSize: 20, color: '#1683FF', fontWeight: 600 }}>去聊天 ›</div>
    </div>
  );
};

export const Create: React.FC = () => {
  const frame = useCurrentFrame();
  const { vertical } = useLayout();
  const msgs: Msg[] = [
    { kind: 'me', text: '帮我造一个会催我早睡的室友，叫早早', at: b(0.5) },
    { kind: 'custom', at: b(1.5), height: 100, node: <DistillSteps at={b(1.5)} /> },
    { kind: 'custom', at: b(4), height: 92, node: <BotCard at={b(4)} /> },
  ];
  // 早早从卡片里蹦出来
  const jump = usePop(b(5), 8, 120);
  const pulse = useBeatPulse();
  // 横版放在左侧字幕下方，竖版放在窗口上方的空白处
  const pos = vertical ? { left: 330, top: 560 } : { left: 360, top: 800 };
  return (
    <Stage
      colors={['#fbf4ec', '#f0d9c0', '#d9e6ff']}
      caption={[
        { text: '一句话', at: b(1) },
        { text: '造一个新朋友', at: b(4), hl: PERSONAS.zaozao.color, newLine: true },
      ]}
      card={<ChatCard persona="master" messages={msgs} status={frame >= b(1.5) && frame < b(4) ? '正在捏人设…' : '在线'} height={720} />}
      extra={
        frame >= b(5) ? (
          <div style={{ position: 'absolute', ...pos, width: 200, height: 200, transform: `translate(-50%, -50%) translateY(${(1 - jump) * 200}px) scale(${jump})` }}>
            <Mascot persona="zaozao" size={200} squash={pulse * 0.8} mood={frame > b(6.5) ? 'flat' : 'wide'} />
            <Sticker at={b(6)} color="#15151a" rotate={-5} size={30} style={{ left: 170, top: 10 }}>几点了你自己看看？</Sticker>
            <Confetti at={b(5)} />
          </div>
        ) : null
      }
      sounds={[...popsFor(msgs), { at: b(4), kind: 'pop' }, { at: b(5), kind: 'whoosh' }]}
    />
  );
};

const Confetti: React.FC<{ at: number }> = ({ at }) => {
  const frame = useCurrentFrame();
  const t = frame - at;
  if (t < 0 || t > 40) return null;
  const colors = ['#F97316', '#8B5CF6', '#12B59C', '#F43F9E', '#FFD43B', '#1683FF'];
  return (
    <>
      {Array.from({ length: 26 }).map((_, i) => {
        const ang = (i / 26) * Math.PI * 2 + i;
        const v = 9 + (i % 5) * 2.5;
        const x = 100 + Math.cos(ang) * v * t;
        const y = 100 + Math.sin(ang) * v * t + 0.35 * t * t;
        return <div key={i} style={{ position: 'absolute', left: x, top: y, width: 14, height: 8, background: colors[i % colors.length], transform: `rotate(${t * 18 + i * 30}deg)`, opacity: 1 - t / 40, borderRadius: 2 }} />;
      })}
    </>
  );
};

// ───────── 9. 记忆与主动关心 ─────────

export const Memory: React.FC = () => {
  const frame = useCurrentFrame();
  const { vertical } = useLayout();
  const c = PERSONAS.shenzhi.color;
  const msgs: Msg[] = [
    { kind: 'tip', text: '3 天前', at: -100 },
    { kind: 'me', text: '周四有个面试，有点紧张', at: -100 },
    { kind: 'bot', text: '紧张很正常呀，前一晚早点睡', at: -100 },
    { kind: 'tip', text: '今天 · TA 主动发来', at: b(1.5) },
    { kind: 'bot', text: '周四的面试，结果怎么样啦？', at: b(2) },
    { kind: 'bot', text: '不管怎样，先歇一会儿吧', at: b(3) },
  ];
  const chip = usePop(b(0.5), 10, 160);
  return (
    <Stage
      colors={['#fff0f6', '#ffc9df', '#e3dcff']}
      caption={[
        { text: '随口一提', at: b(1) },
        { text: 'TA 都记着', at: b(2.5), hl: c, newLine: true },
        { text: '还会主动来问', at: b(4.5), newLine: true },
      ]}
      card={<ChatCard persona="shenzhi" messages={msgs} status="在线" />}
      extra={
        <div style={{ position: 'absolute', ...(vertical ? { left: 230, top: 860 } : { left: 120, top: 800 }), transform: `scale(${chip}) rotate(-4deg)`, background: '#fff', borderRadius: 24, padding: '16px 24px', boxShadow: '0 16px 36px rgba(0,0,0,.16)', fontFamily: FONT, fontSize: 28, display: 'flex', alignItems: 'center', gap: 12, border: `3px solid ${c}` }}>
          <span>📌</span>
          <div>
            <div style={{ fontSize: 19, color: c, fontWeight: 600 }}>共同记忆</div>
            <div>你说周四有个面试</div>
          </div>
          {frame >= b(2) && <div style={{ position: 'absolute', right: -20, top: -14, background: c, color: '#fff', fontSize: 18, padding: '4px 12px', borderRadius: 12, fontWeight: 600 }}>到时间了</div>}
        </div>
      }
      sounds={[{ at: b(0.5), kind: 'pop' }, ...popsFor(msgs.filter((m) => m.at >= 0)), { at: b(2), kind: 'ding' }]}
    />
  );
};

// ───────── 10. 收尾 ─────────

export const Outro: React.FC = () => {
  const frame = useCurrentFrame();
  const { vertical } = useLayout();
  const all: PersonaKey[] = ['chenye', 'xiayou', 'luxi', 'master', 'shenzhi', 'zaozao'];
  const size = vertical ? 140 : 170;
  // 前 6 拍：全员踩拍跳 + 口号；第 6 拍起团子飞散，logo 风车拼起来，圆心正好落在第 8 拍的重音上
  const LOGO_AT = b(8) - 24;
  const scatter = ease(frame, b(5.6), b(6.6));
  const ripplePulse = frame >= b(8) ? Math.exp(-(frame - b(8)) / 6) : 0;
  return (
    <AbsoluteFill style={{ fontFamily: FONT }}>
      <Background colors={['#ffffff', '#ffe3f1', '#dff3ff']} />
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', flexDirection: 'column', opacity: 1 - ease(frame, b(6.2), b(6.8)) }}>
        <div style={{ display: 'flex', gap: vertical ? 14 : 36, alignItems: 'flex-end' }}>
          {all.map((k, i) => {
            const enter = usePopSafe(i * 3);
            const beatIdx = Math.floor(frame / b(1));
            const phase = (frame % b(1)) / b(1);
            const hop = (beatIdx + i) % 2 === 0 ? Math.sin(phase * Math.PI) * 50 : 0;
            const away = scatter * (vertical ? 1400 : 900);
            const dir = i < 3 ? -1 : 1;
            return (
              <div key={k} style={{ transform: `translate(${dir * away * 0.6}px, ${(1 - enter) * 300 - hop - away * 0.5}px) rotate(${dir * scatter * 120}deg)` }}>
                <Mascot persona={k} size={size} squash={hop === 0 ? 0.5 : 0} mood={frame > b(4) ? 'happy' : 'normal'} blinkSeed={i} />
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: 50 }}>
          <Caption
            align="center"
            size={vertical ? 70 : 72}
            chunks={[
              { text: '会想', at: b(1), hl: PERSONAS.xiayou.color },
              { text: '会气', at: b(2), hl: '#3a3a44' },
              { text: '会记', at: b(3), hl: PERSONAS.shenzhi.color },
              { text: '会主动找你', at: b(4), hl: PERSONAS.chenye.color, newLine: vertical },
            ]}
          />
        </div>
      </AbsoluteFill>
      {/* logo 动画：与应用启动画面同款的角色风车 */}
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', transform: `scale(${1 + ripplePulse * 0.04})` }}>
        {frame >= LOGO_AT && <BrandLogo at={LOGO_AT} size={vertical ? 360 : 330} wordmarkAt={b(8) + 6} letterGap={3} />}
        <div style={{ marginTop: 30, fontSize: vertical ? 40 : 38, color: '#6b6b76', letterSpacing: 6, opacity: ease(frame, b(10), b(11)), transform: `translateY(${(1 - ease(frame, b(10), b(11))) * 20}px)` }}>会想 · 会气 · 会记 · 会主动找你</div>
      </AbsoluteFill>
      <div style={{ position: 'absolute', inset: 0, background: '#fff', opacity: ripplePulse * 0.6 }} />
    </AbsoluteFill>
  );
};


export const SCENES = {
  hook: Hook,
  logo: Logo,
  think: Think,
  sulk: Sulk,
  photo: Photo,
  search: Search,
  group: Group,
  create: Create,
  memory: Memory,
  outro: Outro,
} as const;

export const SECTION_COLORS: Record<keyof typeof SCENES, string> = {
  hook: '#8B5CF6',
  logo: '#FFD43B',
  think: PERSONAS.xiayou.color,
  sulk: '#3a3a44',
  photo: PERSONAS.luxi.color,
  search: PERSONAS.chenye.color,
  group: '#5b5bf5',
  create: PERSONAS.zaozao.color,
  memory: PERSONAS.shenzhi.color,
  outro: '#0b0b12',
};

export { BAR };
