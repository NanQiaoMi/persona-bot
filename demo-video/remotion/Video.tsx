import React from 'react';
import { AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame } from 'remotion';
import { BAR, SECTIONS, sectionStart, TOTAL_FRAMES } from './beat';
import { useLayout } from './kit';
import { SCENES, SECTION_COLORS } from './scenes';

/** 切镜头时的彩色斜切甩屏：18 帧扫过全屏，正中间那一帧完全盖住，镜头就在这时切换 */
const Swipe: React.FC<{ color: string }> = ({ color }) => {
  const frame = useCurrentFrame();
  const { W, H } = useLayout();
  const t = frame / 18;
  const x = W * 1.25 - t * W * 2.9;
  return (
    <AbsoluteFill style={{ pointerEvents: 'none', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', left: x - W * 0.3, top: -H * 0.2, width: W * 1.6, height: H * 1.4, background: color, transform: 'skewX(-16deg)' }} />
      <div style={{ position: 'absolute', left: x + W * 1.32, top: -H * 0.2, width: W * 0.08, height: H * 1.4, background: '#fff', opacity: 0.6, transform: 'skewX(-16deg)' }} />
    </AbsoluteFill>
  );
};

export const PersonaBotVideo: React.FC<{ hasBgm?: boolean }> = () => {
  return (
    <AbsoluteFill style={{ background: '#fff' }}>
      {SECTIONS.map((s) => {
        const Scene = SCENES[s.id];
        const from = sectionStart(s.id);
        const dur = s.bars * BAR + (s.id === 'outro' ? TOTAL_FRAMES - (from + s.bars * BAR) : 0);
        return (
          <Sequence key={s.id} from={from} durationInFrames={dur} name={s.id}>
            <Scene />
          </Sequence>
        );
      })}
      {/* 段落之间的甩屏（开场到团子登场用白闪，不加） */}
      {SECTIONS.slice(2).map((s) => (
        <Sequence key={`swipe-${s.id}`} from={sectionStart(s.id) - 9} durationInFrames={18} name={`swipe→${s.id}`}>
          <Swipe color={SECTION_COLORS[s.id]} />
          <Audio src={staticFile('sfx/whoosh.wav')} volume={0.25} />
        </Sequence>
      ))}
      <Audio src={staticFile('music.wav')} volume={0.9} />
    </AbsoluteFill>
  );
};
