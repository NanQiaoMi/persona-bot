import type { PersonaMode, PersonaProfile } from '@/lib/storage/types';

export interface ConversationStarter {
  icon: 'trend' | 'thought' | 'camera' | 'moon' | 'spark' | 'bolt' | 'heart' | 'compass' | 'book' | 'mask';
  title: string;
  sub: string;
  /** 点一下直接发出去的话 */
  text: string;
  enableSearch?: boolean;
}

/** 性格 / 爱好关键词 → 一条适合跟这种人开口的话 */
const THEMES: Array<{ words: string; starter: ConversationStarter }> = [
  {
    words: '毒舌|损友|吐槽|嘴欠|杠精|沙雕|搞笑|幽默',
    starter: { icon: 'bolt', title: '让 TA 损我两句', sub: '今天拖延了一整天，等着挨说', text: '我今天又拖延了一整天，来，随便损，我扛得住' },
  },
  {
    words: '傲娇|嘴硬|别扭|反差',
    starter: { icon: 'mask', title: '问 TA 是不是在等我', sub: '看看 TA 嘴上怎么说', text: '老实说，刚刚是不是在等我找你？' },
  },
  {
    words: '温柔|治愈|共情|倾听|体贴|贴心|善解人意|陪伴',
    starter: { icon: 'heart', title: '跟 TA 说说今天的累', sub: '不用讲道理，陪着就好', text: '今天有点累，不想听道理，就想跟你说说话' },
  },
  {
    words: '粘人|黏人|撒娇|宠溺|恋爱脑',
    starter: { icon: 'heart', title: '问 TA 今天想我没', sub: '直接问，看 TA 怎么接', text: '今天有没有想我？想了几次，如实交代' },
  },
  {
    words: '高冷|慢热|寡言|话少|内向|社恐|安静',
    starter: { icon: 'thought', title: '轻轻打个招呼', sub: '不用找话题，慢慢聊', text: '没什么事，就是过来待一会儿。你在干嘛？' },
  },
  {
    words: '活泼|开朗|元气|话痨|热情|乐天|阳光',
    starter: { icon: 'spark', title: '听 TA 讲今天的趣事', sub: '挑最好玩的那件说', text: '今天有什么好玩的事？挑最好笑的那件讲给我听' },
  },
  {
    words: '理性|逻辑|极客|学霸|冷静|分析|程序员|工程师|科技|编程',
    starter: { icon: 'compass', title: '请 TA 帮我理一理', sub: '两件事拿不定主意', text: '我手上有两件事拿不定先做哪个，你一般怎么判断轻重缓急？' },
  },
  {
    words: '沉稳|成熟|稳重|可靠|靠谱|踏实',
    starter: { icon: 'compass', title: '问问 TA 的主意', sub: '最近有件事心里没底', text: '最近有件事心里没底，想听听你的看法。你遇到这种时候一般怎么办？' },
  },
  {
    words: '摄影|胶片|旅拍|旅行',
    starter: { icon: 'camera', title: '看看 TA 最近拍的', sub: '顺便听听那天的故事', text: '发张你最近拍的照片给我看看，说说那天是什么情况' },
  },
  {
    words: '文艺|音乐|读书|阅读|诗|电影|书房',
    starter: { icon: 'book', title: '跟 TA 要个推荐', sub: '歌、书、电影都行', text: '最近有没有哪首歌、哪本书或者哪部电影让你一直惦记？推荐一个给我' },
  },
  {
    words: '美食|探店|吃货|做饭|厨艺|烹饪',
    starter: { icon: 'spark', title: '今晚吃什么', sub: '把选择困难交给 TA', text: '今晚不知道吃什么，你替我定一个，说出理由' },
  },
  {
    words: '游戏|开黑|电竞|主播',
    starter: { icon: 'bolt', title: '约 TA 打一把', sub: '先聊聊最近在玩什么', text: '最近在玩什么？晚上有空带我打两把吗' },
  },
  {
    words: '健身|运动|跑步|户外|登山|行动派',
    starter: { icon: 'bolt', title: '让 TA 催我动起来', sub: '在沙发上躺一天了', text: '我在沙发上躺一天了，给我安排一件现在马上能做的事' },
  },
  {
    words: '深夜|熬夜|夜猫|电台|失眠',
    starter: { icon: 'moon', title: '睡不着，聊会儿', sub: '说点白天不会说的', text: '有点睡不着。你一般到这个点都在想什么？' },
  },
];

const MODE_STARTER: Record<PersonaMode, ConversationStarter> = {
  authentic: { icon: 'thought', title: '说说你现在在想啥', sub: '听听 TA 没说出口的小想法', text: '说实话，看到我来找你，你第一反应是什么？' },
  fun: { icon: 'trend', title: '聊聊今天的新鲜事', sub: '翻翻网上的动态给你锐评', text: '帮我翻翻今天网上最值得聊的事，挑一件用你的话锐评一下', enableSearch: true },
  companion: { icon: 'moon', title: '忙完一天，求安慰', sub: '按 TA 的脾气来哄', text: '今天忙得够呛，按你的脾气哄我两句' },
  analytical: { icon: 'trend', title: '聊聊今天的新鲜事', sub: '翻翻网上的动态说说看法', text: '帮我翻翻今天网上最值得关注的一件事，说说你怎么看', enableSearch: true },
};

const COMMON: ConversationStarter[] = [
  { icon: 'camera', title: '发张你那边的随手拍', sub: '看看 TA 此刻身边的样子', text: '发张你现在手边的随手拍给我看看呗' },
  { icon: 'thought', title: '问问 TA 今天过得怎样', sub: '从今天最想说的那件事聊起', text: '你今天过得怎么样？挑一件最想说的讲给我听' },
];

/** 按角色的性格、标签、简介、职业挑 3 条开场建议；同一个角色每次结果一致，不调用模型 */
export function buildConversationStarters(persona: {
  profile: Pick<PersonaProfile, 'basicPersonality' | 'personalityTags' | 'bio' | 'occupation'>;
  defaultMode: PersonaMode;
}): ConversationStarter[] {
  const { basicPersonality, personalityTags, bio, occupation } = persona.profile;
  // 越靠前越能代表这个人：主人亲手写的性格 > 标签 > 简介 > 职业
  const text = [basicPersonality, ...(personalityTags || []), bio, occupation].filter(Boolean).join('\n');
  const themed = THEMES.map(({ words, starter }) => ({
    starter,
    // 「不温柔」「不太爱运动」这类否定说法不算
    at: text.search(new RegExp(`(?<!(?:不|没|讨厌)[^，。、；\\n]{0,2})(?:${words})`)),
  }))
    .filter((t) => t.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((t) => t.starter);

  return [...themed, MODE_STARTER[persona.defaultMode] || MODE_STARTER.authentic, ...COMMON].slice(0, 3);
}
