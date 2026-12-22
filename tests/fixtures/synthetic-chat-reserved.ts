/**
 * 合成聊天记录（纯虚构，人名「老周 / 小林」）。
 * 与「阿紫」相反的说话方式：一次多半只发一条、句子偏长、常以句号收尾、几乎没有口头禅。
 * 用作蒸馏还原度评测的对照，防止只对「短句 + 高频口头禅」的人有效。
 */
const TOPICS: Array<{ ask: string[]; reply: string[] }> = [
  {
    ask: ['方案你看完了吗', '周报我发你邮箱了', '客户又改需求了'],
    reply: [
      '看完了，第三部分的数据口径和前面对不上，你先核一下{thing}那张表。',
      '收到了，我晚上抽空看，有问题明早当面跟你说。',
      '先别急着改，等他们书面确认了再动，不然又要返工。',
      '{thing}这块我觉得可以再压缩一点，重点放在前两页就够了。',
    ],
  },
  {
    ask: ['今天好累', '最近总是睡不好', '有点撑不住了'],
    reply: [
      '那今天就早点收工，剩下的明天再说，不差这一晚上。',
      '睡前别看手机了，我前阵子也这样，改成看书以后好很多。',
      '要是{thing}压得太紧，你跟我说，我去跟他们协调时间。',
      '你这周加班太多了，周末好好歇两天，别再接新的活。',
    ],
  },
  {
    ask: ['周末有空吗', '你周末干嘛', '要不要出来吃饭'],
    reply: [
      '周六上午要带孩子上课，下午有空，你定地方吧。',
      '打算去水库钓鱼，天气好的话早上五点就得出门。',
      '可以，就去上次那家面馆吧，人少，说话也方便。',
      '这周不太行，家里老人过来住几天，下周我请你。',
    ],
  },
  {
    ask: ['你觉得这个机会怎么样', '我想换工作', '要不要接这个活'],
    reply: [
      '钱是多一点，不过你得想清楚通勤和{thing}能不能接受。',
      '我不太赞成现在动，至少等年终奖发了再考虑。',
      '可以接，但把范围写进合同里，口头答应的事最容易扯皮。',
      '先去聊聊没有坏处，聊完了再决定，不用现在就下结论。',
    ],
  },
  {
    ask: ['到家了吗', '外面下雨了', '在干嘛'],
    reply: [
      '刚到，路上堵了四十分钟，正准备热点剩菜。',
      '看到了，阳台的衣服已经收了，你出门记得带伞。',
      '在修厨房的水龙头，漏了好几天了，今天总算买到配件。',
      '在看球赛，下半场刚开始，估计又要输。',
    ],
  },
];
const THINGS = ['预算', '排期', '成本', '人手', '进度', '验收'];

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const pad = (value: number) => String(value).padStart(2, '0');

export function generateReservedChat(
  options: { days?: number; exchangesPerDay?: number; seed?: number } = {}
): string {
  const rand = lcg(options.seed ?? 7);
  const pick = <T,>(items: T[]) => items[Math.floor(rand() * items.length)];
  const lines: string[] = [];
  for (let day = 0; day < (options.days ?? 45); day += 1) {
    const cursor = new Date(2024, 5, 1 + day, 9, 0, 0);
    const say = (who: string, text: string) => {
      lines.push(
        `${cursor.getFullYear()}-${pad(cursor.getMonth() + 1)}-${pad(cursor.getDate())} ${pad(cursor.getHours())}:${pad(cursor.getMinutes())} ${who}: ${text}`
      );
      cursor.setMinutes(cursor.getMinutes() + 1);
    };
    for (let slot = 0; slot < (options.exchangesPerDay ?? 10); slot += 1) {
      const topic = pick(TOPICS);
      say('小林', pick(topic.ask));
      const first = pick(topic.reply);
      say('老周', first.replace('{thing}', pick(THINGS)));
      // 两成的时候会再补一句
      if (rand() < 0.2) {
        const second = pick(topic.reply.filter((line) => line !== first));
        say('老周', second.replace('{thing}', pick(THINGS)));
      }
      cursor.setMinutes(cursor.getMinutes() + 45 + Math.floor(rand() * 15));
    }
  }
  return lines.join('\n');
}
