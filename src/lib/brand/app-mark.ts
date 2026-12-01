import { BUILTIN_MASCOT_PRESETS, MASCOT_SHAPES } from "@/components/workspace/mascot-palette";

/**
 * 应用图标「角色风车」：四位内置角色围着中间的主 bot，和启动动画落定后的画面一致。
 * 启动动画（SplashScreen）、登录页标志（AppMark）、favicon / 主屏图标（scripts/gen-app-icons.mjs）
 * 都从这里取几何，改造型只改这一处，然后重新运行生成脚本。
 */

/** 标志框边长（px）。所有坐标都基于这个 150×150 的框 */
export const APP_MARK_BOX = 150;
/** 每个角色在风车里的尺寸 */
export const APP_MARK_PIECE_SIZE = 57.6;
/** 主 bot 半径，以及它和四个角色之间的留白宽度 */
export const APP_MARK_HUB_RADIUS = 18.75;
export const APP_MARK_HUB_GAP = 4.4;
/** 主 bot 的眼睛：宽 5.5、高 11、两眼间距 8.25 */
const EYE_W = 5.5;
const EYE_H = 11;
const EYE_GAP = 8.25;

/** 风车槽位中心：左上、右上、右下、左下 */
const SLOT_CENTERS: Array<[number, number]> = [
  [46.3, 36.3],
  [113.7, 46.3],
  [103.7, 113.7],
  [36.3, 103.7],
];

export const APP_MARK_CREW_SLUGS = ["lu-xi", "xia-you", "shen-zhi", "chen-ye"] as const;

export interface AppMarkPiece {
  slug: string;
  color: string;
  path: string;
  /** 该形状上眼睛的中心点（64×64 坐标系） */
  eye: [number, number];
  /** 在 150×150 标志框里的中心 */
  slot: [number, number];
}

export const APP_MARK_CREW: AppMarkPiece[] = APP_MARK_CREW_SLUGS.map((slug, i) => {
  const preset = BUILTIN_MASCOT_PRESETS[slug];
  const shape = MASCOT_SHAPES.find((s) => s.id === preset.shape)!;
  return { slug, color: preset.color, path: shape.path, eye: shape.eye, slot: SLOT_CENTERS[i] };
});

export interface AppMarkSvgOptions {
  /** 输出的宽高（px）；不传则由外部 CSS 决定 */
  size?: number;
  /** mask 的 id 前缀，同一页面放多个标志时要互不相同 */
  idPrefix?: string;
  /** 主 bot 颜色；`adaptive` 为 true 时这是浅色系统下的颜色 */
  hubColor?: string;
  /**
   * 跟随系统深浅色：深色时主 bot 变成 `hubColorDark`。
   * 只在作为独立 SVG 文件（favicon）时有意义——它读不到页面的 data-theme。
   */
  adaptive?: boolean;
  hubColorDark?: string;
  /** 主 bot 外圈留白涂成什么颜色；不传 = 透明（真正镂空，任何底色上都成立） */
  gapFill?: string;
  /** 整个画布的底板（主屏图标用） */
  background?: { color: string; radius: number };
  /** 标志占画布的比例（0~1），用来给主屏图标留安全边距 */
  scale?: number;
}

/** 视觉上标志实际占据的范围（去掉 150 框四周的空白），让小尺寸图标尽量大 */
const CONTENT_MIN = 6;
const CONTENT_SIZE = APP_MARK_BOX - CONTENT_MIN * 2;

function fmt(n: number): string {
  return Number(n.toFixed(3)).toString();
}

/** 生成整张图标的 SVG 字符串（纯函数，浏览器 / Node 都能用） */
export function buildAppMarkSvg(options: AppMarkSvgOptions = {}): string {
  const {
    size,
    idPrefix = "pb-mark",
    hubColor = "#0A0A0C",
    adaptive = false,
    hubColorDark = "#F4F4F6",
    gapFill,
    background,
    scale = 1,
  } = options;

  const c = APP_MARK_BOX / 2;
  const pieceScale = APP_MARK_PIECE_SIZE / 64;
  const cutId = `${idPrefix}-cut`;
  const eyesId = `${idPrefix}-eyes`;

  // 画布 = 标志内容区按 scale 缩放后居中
  const view = CONTENT_SIZE / scale;
  const viewMin = c - view / 2;

  const pieces = APP_MARK_CREW.map((p) => {
    const tx = p.slot[0] - APP_MARK_PIECE_SIZE / 2;
    const ty = p.slot[1] - APP_MARK_PIECE_SIZE / 2;
    return `<path transform="translate(${fmt(tx)} ${fmt(ty)}) scale(${fmt(pieceScale)})" d="${p.path}" fill="${p.color}"/>`;
  }).join("");

  const eyeY = c - EYE_H / 2;
  const eyeL = c - EYE_GAP / 2 - EYE_W;
  const eyeR = c + EYE_GAP / 2;
  const eyeRects = [eyeL, eyeR]
    .map((x) => `<rect x="${fmt(x)}" y="${fmt(eyeY)}" width="${EYE_W}" height="${EYE_H}" rx="${EYE_W / 2}" fill="#000"/>`)
    .join("");

  const outer = APP_MARK_HUB_RADIUS + APP_MARK_HUB_GAP;
  const box = `x="${fmt(viewMin)}" y="${fmt(viewMin)}" width="${fmt(view)}" height="${fmt(view)}"`;

  const parts: string[] = [];
  const sizeAttr = size ? ` width="${size}" height="${size}"` : "";
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${fmt(viewMin)} ${fmt(viewMin)} ${fmt(view)} ${fmt(view)}"${sizeAttr}>`
  );
  if (adaptive) {
    parts.push(
      `<style>.${idPrefix}-hub{fill:${hubColor}}@media (prefers-color-scheme: dark){.${idPrefix}-hub{fill:${hubColorDark}}}</style>`
    );
  }
  parts.push(
    `<defs>`,
    // 四个角色在主 bot 周围挖出一圈留白
    `<mask id="${cutId}" maskUnits="userSpaceOnUse" ${box}><rect ${box} fill="#fff"/><circle cx="${c}" cy="${c}" r="${fmt(outer)}" fill="#000"/></mask>`,
    // 主 bot 的眼睛是镂空的，透出底色
    `<mask id="${eyesId}" maskUnits="userSpaceOnUse" ${box}><rect ${box} fill="#fff"/>${eyeRects}</mask>`,
    `</defs>`
  );
  if (background) {
    parts.push(`<rect ${box} rx="${fmt(view * background.radius)}" fill="${background.color}"/>`);
  }
  parts.push(`<g mask="url(#${cutId})">${pieces}</g>`);
  if (gapFill) {
    parts.push(`<circle cx="${c}" cy="${c}" r="${fmt(outer)}" fill="${gapFill}"/>`);
  }
  // 用 style 而不是 fill 属性：fill 属性里写 var(--x) 浏览器不认
  const hubFillAttr = adaptive ? `class="${idPrefix}-hub"` : `style="fill:${hubColor}"`;
  parts.push(
    `<circle cx="${c}" cy="${c}" r="${APP_MARK_HUB_RADIUS}" ${hubFillAttr} mask="url(#${eyesId})"/>`,
    `</svg>`
  );
  return parts.join("");
}
