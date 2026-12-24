/** 「关于我」：你只写一次的基本情况。默认谁都看不到，由你逐个角色打开 */
export const ABOUT_ME_FIELDS = [
  { key: 'nickname', label: '怎么称呼', placeholder: '例如：叫我阿宁', max: 20 },
  { key: 'avoid', label: '忌口与过敏', placeholder: '例如：花生过敏，不吃香菜', max: 100 },
  { key: 'schedule', label: '作息', placeholder: '例如：工作日 7 点起，12 点前睡', max: 100 },
  { key: 'other', label: '其他', placeholder: '例如：养了只叫豆包的猫', max: 200 },
] as const;

export type AboutMeField = (typeof ABOUT_ME_FIELDS)[number]['key'];

export interface AboutMe {
  info: Partial<Record<AboutMeField, string>>;
  /** 哪些角色可以知道 */
  sharedWith: string[];
}

export const EMPTY_ABOUT_ME: AboutMe = { info: {}, sharedWith: [] };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseAboutMeInfo(value: unknown): AboutMe['info'] | null {
  if (!isRecord(value)) return null;
  const info: AboutMe['info'] = {};
  for (const { key, max } of ABOUT_ME_FIELDS) {
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== 'string') return null;
    const text = raw.replace(/\s+/g, ' ').trim().slice(0, max);
    if (text) info[key] = text;
  }
  return info;
}

export function parseAboutMe(value: unknown): AboutMe | null {
  if (!isRecord(value)) return null;
  const info = parseAboutMeInfo(value.info ?? {});
  const shared = value.sharedWith ?? [];
  if (!info || !Array.isArray(shared)) return null;
  return { info, sharedWith: [...new Set(shared.filter((s): s is string => typeof s === 'string'))].slice(0, 500) };
}

/** 没有打开给这个角色、或什么都没写时返回空 */
export function buildAboutMeDirective(aboutMe: AboutMe | undefined, slug: string): string {
  if (!aboutMe?.sharedWith.includes(slug)) return '';
  const lines = ABOUT_ME_FIELDS.flatMap(({ key, label }) => (aboutMe.info[key] ? [`- ${label}：${aboutMe.info[key]}`] : []));
  if (lines.length === 0) return '';
  return ['## 对方亲口告诉你的基本情况', ...lines, '- 记在心里，用得上时自然体现，别背诵、别每次都提'].join('\n');
}
