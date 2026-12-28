/**
 * 节拍网格：配乐（scripts/gen-music.ts）和画面都从这里取时间，保证切镜头、弹气泡、字幕都踩在鼓点上。
 * 纯 TS、无依赖，Node 和 Remotion 都能直接引用。
 */
export const FPS = 30;
export const BPM = 120;
/** 一拍 = 0.5 秒 = 15 帧；一小节 4 拍 = 60 帧 */
export const BEAT = (60 / BPM) * FPS;
export const BAR = BEAT * 4;

export type SectionId =
  | 'hook'
  | 'logo'
  | 'think'
  | 'sulk'
  | 'photo'
  | 'search'
  | 'group'
  | 'create'
  | 'memory'
  | 'outro';

/** 段落按小节排布；music 字段决定这一段配乐怎么编 */
export const SECTIONS: Array<{ id: SectionId; bars: number; music: 'intro' | 'drop' | 'groove' | 'break' | 'outro' }> = [
  { id: 'hook', bars: 3, music: 'intro' }, // 凌晨两点的消息：只有铺底和拨弦，最后一小节上升音效
  { id: 'logo', bars: 2, music: 'drop' }, // 团子登场：鼓进来
  { id: 'think', bars: 3, music: 'groove' },
  { id: 'sulk', bars: 3, music: 'break' }, // 「哦。」那一小节音乐骤停，哄好后回来
  { id: 'photo', bars: 2, music: 'groove' },
  { id: 'search', bars: 2, music: 'groove' },
  { id: 'group', bars: 3, music: 'groove' },
  { id: 'create', bars: 2, music: 'groove' },
  { id: 'memory', bars: 2, music: 'groove' },
  { id: 'outro', bars: 3, music: 'outro' },
];

/** 结尾留 1 秒余韵 */
export const TAIL_FRAMES = FPS;

export function sectionStart(id: SectionId): number {
  let bars = 0;
  for (const s of SECTIONS) {
    if (s.id === id) return bars * BAR;
    bars += s.bars;
  }
  throw new Error(`没有段落 ${id}`);
}

export const TOTAL_BARS = SECTIONS.reduce((n, s) => n + s.bars, 0);
export const TOTAL_FRAMES = TOTAL_BARS * BAR + TAIL_FRAMES;

/** 第 n 拍（可小数）对应的帧 */
export const b = (n: number) => Math.round(n * BEAT);
