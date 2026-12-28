import React from 'react';
import { AbsoluteFill, Composition, Img, Still, staticFile } from 'remotion';
import { FPS, TOTAL_FRAMES } from './beat';
import { Background, FONT, Mascot, PERSONAS, type PersonaKey } from './kit';
import { PersonaBotVideo } from './Video';

/** 封面：大标题 + 团子 + 「哦。」名场面 + 鹿汐的照片 */
const Cover: React.FC<{ vertical: boolean }> = ({ vertical }) => {
  const cast: PersonaKey[] = ['chenye', 'xiayou', 'master', 'luxi', 'shenzhi'];
  return (
    <AbsoluteFill style={{ fontFamily: FONT }}>
      <Background colors={['#fff7ec', '#e6d8ff', '#d4f5ec']} />
      <div style={{ position: 'absolute', left: vertical ? 80 : 100, top: vertical ? 110 : 110, fontSize: vertical ? 124 : 120, fontWeight: 700, lineHeight: 1.18, color: '#0b0b12' }}>
        我的 AI 朋友
        <br />
        <span style={{ background: PERSONAS.xiayou.color, color: '#fff', padding: '0 18px', borderRadius: 24 }}>会生气</span>
        <br />
        还会<span style={{ background: PERSONAS.chenye.color, color: '#fff', padding: '0 18px', borderRadius: 24, marginLeft: 12 }}>主动找我</span>
      </div>
      <div style={{ position: 'absolute', left: vertical ? 80 : 100, ...(vertical ? { top: 640 } : { bottom: 100 }), display: 'flex', gap: 22, alignItems: 'flex-end' }}>
        {cast.map((k, i) => (
          <Mascot key={k} persona={k} size={vertical ? 150 : 130} mood={i % 2 ? 'happy' : 'normal'} />
        ))}
      </div>
      {/* 名场面气泡 */}
      <div style={{ position: 'absolute', right: vertical ? 640 : 640, top: vertical ? 1080 : 560, background: '#F1F1F5', fontSize: 72, fontWeight: 700, padding: '18px 44px', borderRadius: 40, borderBottomLeftRadius: 10, transform: 'rotate(-6deg)', boxShadow: '0 20px 40px rgba(0,0,0,.15)' }}>哦。</div>
      <div style={{ position: 'absolute', right: vertical ? 120 : 110, top: vertical ? 1000 : 170, width: vertical ? 560 : 470, background: '#fff', padding: 18, paddingBottom: 60, borderRadius: 14, transform: 'rotate(5deg)', boxShadow: '0 30px 60px rgba(0,0,0,.25)' }}>
        <Img src={staticFile('media/luxi-sunset.jpg')} style={{ width: '100%', height: vertical ? 420 : 380, objectFit: 'cover', borderRadius: 6 }} />
        <div style={{ position: 'absolute', bottom: 16, left: 24, fontSize: 26, color: '#888' }}>鹿汐 · 现拍现发</div>
      </div>
    </AbsoluteFill>
  );
};

export const Root: React.FC = () => (
  <>
    <Composition id="Demo16x9" component={PersonaBotVideo} durationInFrames={TOTAL_FRAMES} fps={FPS} width={1920} height={1080} defaultProps={{ hasBgm: false }} />
    <Composition id="Demo9x16" component={PersonaBotVideo} durationInFrames={TOTAL_FRAMES} fps={FPS} width={1080} height={1920} defaultProps={{ hasBgm: false }} />
    <Still id="Cover16x9" component={Cover} width={1920} height={1080} defaultProps={{ vertical: false }} />
    <Still id="Cover3x4" component={Cover} width={1242} height={1656} defaultProps={{ vertical: true }} />
  </>
);
