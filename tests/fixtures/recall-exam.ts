import type { ConversationMessage } from '@/lib/storage/types';

/**
 * 「以前聊过什么」考题：全部是合成内容。
 * set=dev 用来调规则；set=holdout 只用来验收，调规则时不看它的逐题结果；
 * set=reworded 是问法和原话几乎没有相同的字，关键词检索天生吃亏，用来看清它的上限。
 */
export interface RecallQuestion {
  set: 'dev' | 'holdout' | 'reworded';
  /** 当时聊了什么（按先后），第一条从 daysAgo 天前开始 */
  said: Array<[role: 'user' | 'assistant', text: string]>;
  daysAgo: number;
  ask: string;
  /** 检索结果里出现它才算想起来 */
  answer: string;
}

const u = 'user' as const;
const a = 'assistant' as const;

export const RECALL_QUESTIONS: RecallQuestion[] = [
  { set: 'dev', daysAgo: 200, said: [[u, '我家猫叫年糕，是只三花'], [a, '年糕好可爱']], ask: '你还记得我家猫叫什么吗', answer: '年糕' },
  { set: 'dev', daysAgo: 170, said: [[u, '我对花生过敏，吃一口嘴就肿'], [a, '那以后点菜我帮你盯着']], ask: '我之前说过我对什么过敏来着', answer: '花生' },
  { set: 'dev', daysAgo: 150, said: [[u, '下个月要去厦门出差三天'], [a, '记得去吃沙茶面']], ask: '上次我说去哪出差来着', answer: '厦门' },
  { set: 'dev', daysAgo: 140, said: [[u, '面试过了！是那家做地图的公司'], [a, '我就说你可以']], ask: '我当时面试过的是哪家公司', answer: '地图' },
  { set: 'dev', daysAgo: 120, said: [[u, '我妈做的红烧排骨是全世界最好吃的'], [a, '说得我饿了']], ask: '还记得我妈做什么菜最好吃吗', answer: '红烧排骨' },
  { set: 'dev', daysAgo: 110, said: [[u, '我把手机掉火锅里了'], [a, '……这也行？'], [u, '捞出来居然还能用']], ask: '记得我手机掉哪里了吗', answer: '火锅' },
  { set: 'dev', daysAgo: 95, said: [[a, '我最喜欢的电影是花样年华'], [u, '我也看过，很美']], ask: '你说过你最喜欢哪部电影', answer: '花样年华' },
  { set: 'dev', daysAgo: 80, said: [[u, '报了个吉他班，每周三晚上上课'], [a, '以后弹给我听']], ask: '我吉他班是周几上课来着', answer: '周三' },
  { set: 'dev', daysAgo: 75, said: [[u, '小时候在绍兴外婆家长大的'], [a, '难怪你爱吃梅干菜']], ask: '你记得我小时候在哪长大吗', answer: '绍兴' },
  { set: 'dev', daysAgo: 60, said: [[u, '最近总失眠，三点才睡着'], [a, '睡前别刷手机了']], ask: '之前我跟你说睡不着那次，是几点才睡的', answer: '三点' },
  { set: 'dev', daysAgo: 45, said: [[u, '房东要涨租，从四千二涨到四千八'], [a, '太黑了吧']], ask: '房东上次要涨到多少租金', answer: '四千八' },
  { set: 'dev', daysAgo: 40, said: [[a, '我们约好了，等你考完试去看海'], [u, '一言为定']], ask: '我们之前约好考完试去干嘛', answer: '看海' },
  { set: 'dev', daysAgo: 30, said: [[u, '我同事老赵居然偷吃我的酸奶'], [a, '报警吧']], ask: '偷吃我酸奶的是谁来着', answer: '老赵' },
  { set: 'dev', daysAgo: 1, said: [[u, '今天去修了自行车，换了刹车线'], [a, '安全第一']], ask: '昨天我去修了什么', answer: '自行车' },

  { set: 'holdout', daysAgo: 210, said: [[u, '我生日是十月十七号，别忘了'], [a, '记在小本本上了']], ask: '你还记得我生日是哪天吗', answer: '十月十七' },
  { set: 'holdout', daysAgo: 190, said: [[u, '我大学学的是土木工程，后来转行了'], [a, '转得好']], ask: '我跟你讲过我大学学什么专业吗', answer: '土木' },
  { set: 'holdout', daysAgo: 165, said: [[u, '我弟弟在成都读研二'], [a, '那你去成都有人接待了']], ask: '我弟在哪读研你还记得不', answer: '成都' },
  { set: 'holdout', daysAgo: 145, said: [[u, '昨晚梦到自己会飞，还撞到了电线杆'], [a, '哈哈哈哈梦里都这么倒霉']], ask: '我以前梦到自己会飞，结果撞到啥了', answer: '电线杆' },
  { set: 'holdout', daysAgo: 130, said: [[u, '我把钥匙忘在理发店了'], [a, '你这记性']], ask: '那次我钥匙落在哪了来着', answer: '理发店' },
  { set: 'holdout', daysAgo: 115, said: [[a, '我小学的时候养过一只乌龟，叫闪电'], [u, '乌龟叫闪电可还行']], ask: '你养的乌龟叫什么名字来着', answer: '闪电' },
  { set: 'holdout', daysAgo: 100, said: [[u, '买了双登山鞋，准备爬黄山'], [a, '记得带雨衣']], ask: '我之前说准备去爬哪座山', answer: '黄山' },
  { set: 'holdout', daysAgo: 90, said: [[u, '体检查出来有点贫血'], [a, '多吃点红肉，别熬夜']], ask: '上次体检我查出来什么问题', answer: '贫血' },
  { set: 'holdout', daysAgo: 70, said: [[u, '我最讨厌吃香菜，闻到就想跑'], [a, '收到，以后都不放']], ask: '你知道我最讨厌吃什么吧，我说过的', answer: '香菜' },
  { set: 'holdout', daysAgo: 55, said: [[u, '驾照科目二挂了两次，心态崩了'], [a, '第三次稳过']], ask: '我科目二当时挂了几次', answer: '两次' },
  { set: 'holdout', daysAgo: 50, said: [[u, '跟室友吵架了，因为她半夜开音响'], [a, '换我也气']], ask: '我之前跟室友为什么吵架来着', answer: '音响' },
  { set: 'holdout', daysAgo: 35, said: [[u, '老板让我接手深圳那个项目'], [a, '升职的前奏？']], ask: '记得老板让我接手哪个项目吗', answer: '深圳' },
  { set: 'holdout', daysAgo: 25, said: [[a, '等你生病好了，我请你喝杨枝甘露'], [u, '说话算话']], ask: '你上次答应等我病好了请我喝什么', answer: '杨枝甘露' },
  { set: 'holdout', daysAgo: 1, said: [[u, '下午把阳台的薄荷剪了泡水喝'], [a, '清爽']], ask: '昨天我拿什么泡水喝的', answer: '薄荷' },

  { set: 'reworded', daysAgo: 205, said: [[u, '我怕高，站在天桥上腿都软'], [a, '那我们走地下通道']], ask: '还记得我有什么害怕的东西吗', answer: '怕高' },
  { set: 'reworded', daysAgo: 185, said: [[u, '我爸退休前是开火车的'], [a, '好酷']], ask: '我父亲以前是做什么职业的', answer: '开火车' },
  { set: 'reworded', daysAgo: 160, said: [[u, '分手了，谈了三年还是散了'], [a, '我在呢，想说就说']], ask: '你记得我上一段感情持续了多久吗', answer: '三年' },
  { set: 'reworded', daysAgo: 135, said: [[u, '刚领养了一只柯基，屁股超圆'], [a, '快发照片']], ask: '我家狗是什么品种你还记得吗', answer: '柯基' },
  { set: 'reworded', daysAgo: 105, said: [[u, '我住十六楼，电梯坏了爬上来的'], [a, '腿还在吗']], ask: '你记得我家在第几层吗', answer: '十六' },
  { set: 'reworded', daysAgo: 85, said: [[u, '奖金发了两万，请自己吃了顿日料'], [a, '富婆贴贴']], ask: '我上次拿到多少钱来着', answer: '两万' },
  { set: 'reworded', daysAgo: 65, said: [[u, '把膝盖摔破了，缝了五针'], [a, '疼不疼啊']], ask: '还记得我之前受伤那次吗', answer: '膝盖' },
  { set: 'reworded', daysAgo: 28, said: [[u, '在学做提拉米苏，第一次就成功了'], [a, '留一块给我']], ask: '我之前做成功的那个甜品是什么', answer: '提拉米苏' },
];

/** 从没聊过的事：不该端出任何「往事」来充数 */
export const NEVER_DISCUSSED: Array<{ set: 'dev' | 'holdout'; ask: string }> = [
  { set: 'dev', ask: '你还记得我以前说的那把小提琴吗' },
  { set: 'dev', ask: '我之前跟你讲过我去冰岛的事吗' },
  { set: 'dev', ask: '上次我说的那个牙医叫什么' },
  { set: 'dev', ask: '记得我前女友的名字吗' },
  { set: 'dev', ask: '我之前说过我爷爷的职业吗' },
  { set: 'dev', ask: '还记得我们一起滑雪那次吗' },
  { set: 'holdout', ask: '我以前跟你提过我的纹身吧' },
  { set: 'holdout', ask: '你记得我中彩票那回吗' },
  { set: 'holdout', ask: '上次我推荐你的那本侦探小说叫什么' },
  { set: 'holdout', ask: '还记得我丢掉的护照吗' },
  { set: 'holdout', ask: '我说过我表姐的婚礼在哪办吗' },
  { set: 'holdout', ask: '之前我学潜水的教练姓什么' },
];

/** 平常的话，没有在问以前：不该硬塞往事 */
export const SMALL_TALK = ['在干嘛', '好困啊', '今天天气不错', '哈哈哈哈笑死', '我去洗澡了', '晚饭吃什么好呢', '周末想出去走走', '嗯嗯好的', '你说呢', '刚下班，累死了'];

/** 日常闲聊填充：故意和考题共用一部分词（吃、上班、手机、电影…），避免一搜就中 */
const FILLER: Array<[string, string]> = [
  ['今天上班好累', '辛苦了，早点休息'], ['中午吃了碗面', '什么面，好吃吗'], ['在看电影，有点无聊', '那就关了睡觉'],
  ['手机快没电了', '去充电呀'], ['楼下的猫又在叫', '春天到了'], ['晚上想喝奶茶', '喝了又睡不着'],
  ['老板又开会', '又画饼了吧'], ['周末不知道去哪玩', '在家躺着也行'], ['下雨了没带伞', '等雨停了再走'],
  ['刚洗完澡', '头发吹干再睡'], ['地铁上好挤', '到站跟我说一声'], ['今天有点冷', '多穿点'],
  ['我妈打电话来了', '好好跟她聊'], ['游戏又输了', '菜就多练'], ['困了，先睡了', '晚安'],
  ['同事请我喝咖啡', '不错啊'], ['作业写不完了', '写完再说话'], ['刚跑完步', '跑了几公里'],
  ['买了件新衣服', '发来看看'], ['外卖迟到了一小时', '给差评'], ['我在公司加班', '别太晚回家'], ['在做饭', '做什么好吃的'],
];

/** 生成 total 条左右的合成聊天，考题按 daysAgo 插进对应日期，时间递增 */
export function buildRecallHistory(total: number, now: Date): ConversationMessage[] {
  const spanDays = 220;
  const out: Array<{ at: number; role: 'user' | 'assistant'; content: string }> = [];
  const pairs = Math.floor(total / 2);
  for (let i = 0; i < pairs; i += 1) {
    const [q, r] = FILLER[(i * 7 + Math.floor(i / 22)) % FILLER.length];
    const at = now.getTime() - spanDays * 86_400_000 * (1 - i / pairs);
    out.push({ at, role: u, content: q }, { at: at + 30_000, role: a, content: r });
  }
  for (const q of RECALL_QUESTIONS) {
    // 中午 12 点，避开跨天
    const day = new Date(now.getTime() - q.daysAgo * 86_400_000);
    day.setHours(12, 0, 0, 0);
    q.said.forEach(([role, content], k) => out.push({ at: day.getTime() + k * 1000, role, content }));
  }
  return out
    .sort((x, y) => x.at - y.at)
    .map((m, i) => ({ id: `r${i}`, role: m.role, content: m.content, timestamp: new Date(m.at).toISOString() }));
}
