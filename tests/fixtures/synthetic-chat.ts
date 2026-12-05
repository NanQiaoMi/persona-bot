/**
 * 合成聊天记录生成器（纯虚构，人名「阿紫 / 小明」，不含任何真实聊天）。
 * 阿紫是要蒸馏的 TA，口头禅「芜湖」「冲鸭」「好家伙」，常叫对方「笨蛋」；
 * 小明是「我」，常说「收到」。中间埋了几件可以核对出处的事件。
 */

const SELF_LINES = [
  '收到，我下班就去',
  '今天加班到好晚',
  '你吃饭了没',
  '周末有什么安排',
  '收到收到',
  '我刚到家',
  '明天要早起开会',
  '这个视频你看了吗',
  '收到，马上来',
  '好困啊',
  '刚开完会，脑子嗡嗡的',
  '晚上吃什么',
];

const TARGET_LINES = [
  '芜湖，终于下班了',
  '笨蛋，你又忘记吃饭了吧',
  '好家伙这也太离谱了',
  '冲鸭冲鸭',
  '笨蛋，早点睡',
  '芜湖起飞',
  '今天食堂的面还挺好吃',
  '我在地铁上快到了',
  '好家伙，又下雨了',
  '那你记得带伞',
  '笨蛋，我在楼下等你',
  '周末想去爬山',
  '冲鸭，今天也要元气满满',
  '我刚洗完澡',
  '我们组今天又被老板夸了',
  '你听我说完嘛',
];

/** 埋进记录里的真实事件：第 day 天的第 slot 轮由阿紫说出 */
export const PLANTED_EVENTS = [
  { day: 9, slot: 3, text: '下周六一起去看莫奈展吧' },
  { day: 16, slot: 5, text: '莫奈展排队排了一个小时，累死了' },
  { day: 29, slot: 2, text: '我搬家到朝阳了，离你近多了' },
];

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function stamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 生成约 2000 条的微信行内格式聊天记录 */
export function generateSyntheticChat(options: { days?: number; exchangesPerDay?: number; seed?: number } = {}): string {
  const days = options.days ?? 45;
  const exchanges = options.exchangesPerDay ?? 15;
  const rand = lcg(options.seed ?? 42);
  const pick = <T,>(items: T[]) => items[Math.floor(rand() * items.length)];
  const lines: string[] = [];
  for (let day = 0; day < days; day += 1) {
    const cursor = new Date(2024, 2, 1 + day, 9, 0, 0);
    for (let slot = 0; slot < exchanges; slot += 1) {
      lines.push(`${stamp(cursor)} 小明: ${pick(SELF_LINES)}`);
      cursor.setMinutes(cursor.getMinutes() + 1 + Math.floor(rand() * 4));
      const planted = PLANTED_EVENTS.find((event) => event.day === day && event.slot === slot);
      const bubbles = 1 + Math.floor(rand() * 3);
      for (let b = 0; b < bubbles; b += 1) {
        const text = planted && b === 0 ? planted.text : pick(TARGET_LINES);
        lines.push(`${stamp(cursor)} 阿紫: ${text}`);
        cursor.setMinutes(cursor.getMinutes() + 1);
      }
      cursor.setMinutes(cursor.getMinutes() + 30 + Math.floor(rand() * 15));
    }
  }
  return lines.join('\n');
}
