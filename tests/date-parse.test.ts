import { describe, expect, it } from 'vitest';
import { parseSpokenDateTime } from '@/lib/persona/date-parse';
import { voiceInputProblem } from '@/lib/ui/voice-input';

// 2026-12-24 周四 15:00
const NOW = new Date(2026, 11, 24, 15, 0);

function parse(text: string, now = NOW): string | null {
  const r = parseSpokenDateTime(text, now);
  if (!r) return null;
  const d = `${r.day.getFullYear()}-${r.day.getMonth() + 1}-${r.day.getDate()}`;
  return r.clock ? `${d} ${r.clock.hour}:${String(r.clock.minute).padStart(2, '0')}` : d;
}

describe('日期', () => {
  it.each([
    ['1月15号面试', '2027-1-15'],
    ['1 月 15 日体检', '2027-1-15'],
    ['一月十五号面试', '2027-1-15'],
    ['十二月三十一号搬家', '2026-12-31'],
    ['明年3月5号答辩', '2027-3-5'],
    ['26号面试', '2026-12-26'],
    ['15号面试', '2027-1-15'],
    ['下个月8号面试', '2027-1-8'],
    ['月底交稿', '2026-12-31'],
    ['下个月底交稿', '2027-1-31'],
    ['下月初出差', '2027-1-5'],
    ['下个月出差', '2027-1-31'],
    ['2月底答辩', '2027-2-28'],
    ['年底考试', '2026-12-31'],
    ['大后天体检', '2026-12-27'],
    ['三天后面试', '2026-12-27'],
    ['两周后考试', '2027-1-7'],
  ])('%s → %s', (text, expected) => expect(parse(text)).toBe(expected));

  it('刚过去的、不存在的日期不猜', () => {
    expect(parse('12月20号的面试')).toBeNull();
    expect(parse('这个月20号面试')).toBeNull();
    expect(parse('2月30号面试')).toBeNull();
    expect(parse('13月5号面试')).toBeNull();
    expect(parse('坐3号线去面试')).toBeNull();
    expect(parse('面试')).toBeNull();
  });

  it('闰年与月末', () => {
    expect(parse('2月29号考试')).toBeNull();
    expect(parse('2月29号考试', new Date(2027, 11, 24))).toBe('2028-2-29');
    expect(parse('2月底考试', new Date(2028, 0, 5))).toBe('2028-2-29');
    expect(parse('下个月出差', new Date(2027, 0, 31))).toBe('2027-2-28');
    expect(parse('31号考试', new Date(2027, 3, 10))).toBe('2027-5-31');
    expect(parse('明天考试', new Date(2026, 11, 31, 9))).toBe('2027-1-1');
  });
});

describe('钟点', () => {
  it.each([
    ['明天下午3点面试', '2026-12-25 15:00'],
    ['明天3点面试', '2026-12-25 15:00'],
    ['明天8点提醒我', '2026-12-25 8:00'],
    ['明天上午十点半体检', '2026-12-25 10:30'],
    ['后天14:20的高铁', '2026-12-26 14:20'],
    ['今晚8点约会', '2026-12-24 20:00'],
    ['8点开会', '2026-12-24 20:00'],
    ['中午12点体检', '2026-12-24 12:00'],
    ['明天凌晨2点航班', '2026-12-25 2:00'],
    ['今晚12点航班', '2026-12-24 24:00'],
    ['明天下午一点面试', '2026-12-25 13:00'],
    ['1月15号晚上7点一刻演出', '2027-1-15 19:15'],
  ])('%s → %s', (text, expected) => expect(parse(text)).toBe(expected));

  it('「一点」「3点建议」不是钟点', () => {
    expect(parse('明天一点都不想面试')).toBe('2026-12-25');
    expect(parse('明天早一点去考试')).toBe('2026-12-25');
    expect(parse('明天面试给我3点建议')).toBe('2026-12-25');
  });
});

describe('语音输入的失败说明', () => {
  it('说明原因，自己取消的不打扰', () => {
    expect(voiceInputProblem('aborted', true)).toBeNull();
    expect(voiceInputProblem('unsupported', true)).toContain('不支持');
    expect(voiceInputProblem('not-allowed', true)).toContain('权限');
    expect(voiceInputProblem('not-allowed', false)).toContain('局域网');
    expect(voiceInputProblem('whatever', true)).toBeTruthy();
  });
});
