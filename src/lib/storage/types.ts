import type { BackgroundLimits } from '@/lib/usage/types';
import type { AboutMe } from '@/lib/persona/about-me';
import type { BackgroundNotifySettings } from '@/lib/proactive/background-notify';
import type { PersonaSpec, TemperamentArchetype } from '@/lib/persona/spec';

export type PersonaMode = 'authentic' | 'fun' | 'companion' | 'analytical';

export interface PersonaProfile {
  mbti?: string;
  zodiac?: string;
  attachment?: string;
  duration?: string;
  howMet?: string;
  breakupTime?: string;
  occupation?: string;
  personalityTags: string[];
  avatarEmoji?: string;
  avatarShape?: string;
  avatarColor?: string;
  avatarImage?: string;
  accentColor?: string;
  appearanceAnchor?: string;
  appearanceAnchorLocked?: boolean;
  /** 主人亲手写的一句话性格（创建时填，之后可在资料库改），每次聊天都会带进人设 */
  basicPersonality?: string;
  /** false 表示你关掉了「允许 TA 主动找我」 */
  allowProactive?: boolean;
  referenceImageUrl?: string;
  bio?: string;
  /** 朋友圈封面图（生成或手动保存后的本地媒体 URL） */
  momentsCoverUrl?: string;
  /** 封面生成时使用的画面描述，便于回溯与「换一张」对比 */
  momentsCoverPrompt?: string;
  /** 封面生成时间（ISO） */
  momentsCoverAt?: string;
}

export interface SulkingState {
  level: 1 | 2 | 3;
  reason: string;
  remainingTurns: number;
  since: string;
  /** 本次闹别扭对应的脾气原型 */
  archetype?: TemperamentArchetype;
  /** spicy 档下保留的最近 1~2 条未翻篇旧疙瘩 */
  grudges?: string[];
}

export interface PersonaEmotionSnapshot {
  primary: string;
  pleasure: number;
  arousal: number;
  dominance: number;
  intensity: number;
  moodLabel?: string;
  lastUpdated: string;
  decayRate: number;
  sulking?: SulkingState;
  /** 最近若干轮 PAD 向量（最多 5 条），用于跨轮计算情绪新颖度与走势 */
  recentPad?: Array<{ p: number; a: number; d: number }>;
  /** 情绪状态乐观并发版本号，每次写入递增 */
  version?: number;
}

export interface CorrectionItem {
  id: string;
  timestamp: string;
  userInput: string;
  botResponse: string;
  correction: string;
  category: 'style' | 'emotion' | 'fact' | 'general';
}

export interface PersonaRecord {
  slug: string;
  name: string;
  version: string;
  isPreset?: boolean;
  isMaster?: boolean;
  /** 归属用户 ID（内置预设为 null，未认领/本地单用户模式可为 undefined 或 null） */
  ownerId?: string | null;
  /** 情绪与好感度乐观并发版本号，每次情绪更新递增 */
  emotionVersion?: number;
  defaultMode: PersonaMode;
  profile: PersonaProfile;
  personaMd: string;
  memoriesMd: string;
  aiProfileMd: string;
  emotionState: PersonaEmotionSnapshot;
  intimacy: number;
  corrections: CorrectionItem[];
  /** 结构化人格规格：本人风格指纹、性格特质与习得条目（persona.md 的 6/7/纠偏小节由它渲染） */
  spec?: PersonaSpec;
  /** 自进化游标（持久化，重启不丢） */
  evolution?: PersonaEvolutionState;
  /** 关系账本：好感度每日增量上限与冷落衰减依据 */
  relationship?: PersonaRelationshipState;
  createdAt: string;
  updatedAt: string;
}

export interface PersonaEvolutionState {
  lastEvolvedUserTurn: number;
  lastEvolvedAt?: string;
  /** 已经整理到哪条消息（那条消息的时间）；以前的数据没有，按 lastEvolvedAt 算 */
  reviewedUntil?: string;
  /** 没整理成时，最早什么时候再试 */
  retryAt?: string;
  /** 连续没整理成的次数 */
  failures?: number;
  /** 上次整理后累计的负面/显式反馈信号数，用于信号驱动触发 */
  pendingSignals?: number;
}

export interface PersonaRelationshipState {
  /** 记账日期 YYYY-MM-DD（本地时区） */
  ledgerDate: string;
  /** 当天累计净增好感 */
  gainedToday: number;
  lastChatAt?: string;
}

export type SnapshotKind = 'manual' | 'auto';

export interface DailyLifeMomentDigest {
  id: string;
  content: string;
  topic?: string;
  location?: string;
  createdAt: string;
}

export interface DailyLifeState {
  /** YYYY-MM-DD 本地日期 */
  dateKey: string;
  /** 今日主线小事（单聊 / 朋友圈 / 群聊 / 主动破冰共享） */
  mainEvent: string;
  /** 当日情绪底色（随情绪/闹别扭同步更新） */
  moodTone: string;
  /** 今日及近 48h 内已发朋友圈摘要，最多 3 条 */
  recentMoments: DailyLifeMomentDigest[];
  updatedAt: string;
}

export interface PersonaSummary {
  slug: string;
  name: string;
  version: string;
  isPreset: boolean;
  isMaster?: boolean;
  defaultMode: PersonaMode;
  profile: PersonaProfile;
  emotionState: PersonaEmotionSnapshot;
  intimacy: number;
  lastMessage?: string;
  lastActive: string;
  createdAt: string;
  updatedAt: string;
}

export interface InterBotReport {
  slug: string;
  name: string;
  shape?: string;
  color?: string;
  summary: string;
  timestamp: string;
}

export interface SearchResultItem {
  title: string;
  snippet: string;
  url?: string;
  source: string;
}

export interface MediaCard {
  type: 'photo' | 'sticker' | 'voice';
  caption: string;
  status?: 'generating' | 'ready' | 'error';
  imageUrl?: string;
  prompt?: string;
  model?: string;
  errorHint?: string;
  durationSec?: number;
  mood?: string;
  /** 照片 / 表情包：已经尝试生成的次数（自动最多 3 次，手动重试从头算） */
  attempts?: number;
  /** 最近一次开始生成的时间 */
  lastAttemptAt?: string;
  /** 失败后下一次自动重试的时间；次数用完时为空 */
  nextRetryAt?: string;
  /** 生图服务暂时连不上，等恢复后自动补发 */
  waitingForNetwork?: boolean;
}

export interface PageCardMetric {
  value: string;
  label: string;
  detail: string;
  tone?: 'neutral' | 'amber' | 'teal' | 'rose';
}

export interface PageArtifactCardData {
  id: string;
  title: string;
  subtitle: string;
  metrics: PageCardMetric[];
  statusNotice: string;
  footerLabel: string;
  fullContent?: string;
  sources?: SearchResultItem[];
  /** 'search'：新版搜索总结卡片（标题 + 导语 + 要点 + 来源）；没有此字段的是旧版卡片 */
  kind?: 'search';
  /** 一句话导语 */
  lede?: string;
  /** 3–5 条要点，sources 为引用的来源编号（从 1 开始，对应 sources 数组） */
  highlights?: { title: string; detail: string; sources: number[] }[];
  /** 生成时间（ISO） */
  generatedAt?: string;
  /** 角色对这次搜索的回复全文，展开阅读时显示为「TA 的看法」 */
  personaTake?: string;
  /** 角色名 */
  personaName?: string;
}

export interface PendingFollowup {
  delaySec: number;
  content: string;
  fromBot?: {
    slug: string;
    name: string;
    shape?: string;
    color?: string;
  };
}

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  thought?: string;
  thoughtDurationMs?: number;
  searchQuery?: string;
  searchResults?: SearchResultItem[];
  pageCard?: PageArtifactCardData;
  interBotReports?: InterBotReport[];
  fromBot?: {
    slug: string;
    name: string;
    shape?: string;
    color?: string;
  };
  isFollowup?: boolean;
  workingStatus?: string;
  mode?: PersonaMode;
  mood?: string;
  intimacyChange?: number;
  imageUrl?: string;
  mediaCards?: MediaCard[];
  bursts?: string[];
  modelUsed?: string;
  isDemoMode?: boolean;
  /** 本轮回复的风格评测结果（仅供自进化与成长面板使用，不注入 Prompt） */
  styleMetrics?: MessageStyleMetrics;
  /** 主 bot 发起群聊后在主频道留下的入群卡片 */
  groupInvite?: GroupInviteCard;
  /** 主 bot 在对话里帮你建好的新 Bot */
  botCreated?: BotCreatedCard;
  /** 群聊：引用回复的那条消息 */
  quote?: MessageQuote;
  /** 群聊：系统提示（如「夏柚 拍了拍 鹿汐」），居中显示，不算任何人的发言 */
  systemTip?: boolean;
  /** 群聊：角色自己聊起来的消息；catchup 表示「你不在时」补上的 */
  ambient?: 'idle' | 'catchup';
  /** 角色自己主动发来的消息（不是回复你）；catchup 表示「你不在时」发的，reminder 是你让 TA 到点提醒的 */
  proactive?: 'tick' | 'catchup' | 'reminder';
  /** 你收藏这条消息的时间；存在消息自己身上，清空、恢复、归档和备份都跟着走 */
  favoritedAt?: string;
  /** 你发的照片拍了什么，一句话；空字符串表示你删掉了，不再自动写 */
  photoNote?: string;
}

export interface MessageQuote {
  id: string;
  name: string;
  text: string;
}

export interface BotCreatedCard {
  slug: string;
  name: string;
  personality?: string;
  appearance?: string;
  shape?: string;
  color?: string;
  /** 在群里建的：已经拉进了这个群 */
  joinedGroupId?: string;
}

export interface GroupInviteCard {
  groupId: string;
  name: string;
  memberNames: string[];
  topic?: string;
}

/** 主 bot 发起的多角色群聊 */
export interface GroupChat {
  id: string;
  name: string;
  topic?: string;
  memberSlugs: string[];
  /** 群聊刚建好、还没有角色开口时为 true，前端进群后自动请主 bot 开场 */
  pendingKickoff?: boolean;
  lastMessage?: string;
  /** 最近几次角色自己聊起来的时间（ISO），用于冷却与每小时上限 */
  ambientLog?: string[];
  /** 列表接口附带（不存盘）：最后一条时间，以及相对你看过的最后一条之后的未读数 */
  lastMessageAt?: string;
  lastMessageId?: string;
  unreadCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MessageStyleMetrics {
  likeness: number;
  deAI: number;
  emojiCount: number;
  avgBubbleLen: number;
  aiClicheHits: number;
  oocHits: number;
  hostQuestion: boolean;
}

export interface RuntimeSettings {
  llmProvider: 'local_gateway' | 'xai' | 'deepseek' | 'openai' | 'ollama' | 'custom';
  llmBaseUrl: string;
  llmApiKey: string;
  llmModel: string;
  imageModel?: string;
  enableAutoSticker?: boolean;
  enableAutoPhoto?: boolean;
  searchProvider: 'gateway' | 'builtin' | 'tavily' | 'serper';
  /** 联网搜索接口地址；留空则用模型网关地址 + /search */
  searchGatewayUrl?: string;
  tavilyApiKey: string;
  serperApiKey: string;
  defaultThinkMode: boolean;
  defaultDeepSearch: boolean;
  theme: 'dark' | 'light';
  /** 后台提醒；没设置过就是关闭 */
  backgroundNotify?: BackgroundNotifySettings;
  /** 后台任务的开关与每日上限；没设置过就是都开、不限 */
  backgroundLimits?: BackgroundLimits;
  /** 每周自动在本机备份；没设置过就是开 */
  autoBackup?: boolean;
  /** 「关于我」；只经 /api/about-me 读写，设置接口不返回也不接受 */
  aboutMe?: AboutMe;
}

export interface PersonaSnapshot {
  id: string;
  createdAt: string;
  /** manual：用户手动/安全备份（独立配额，不被自动快照挤掉）；auto：自进化自动存档 */
  kind?: SnapshotKind;
  reason: string;
  summary?: string;
  personaMd: string;
  memoriesMd: string;
  aiProfileMd: string;
  profile: PersonaProfile;
  corrections: CorrectionItem[];
  intimacy: number;
  emotionState: PersonaEmotionSnapshot;
  spec?: PersonaSpec;
}

export interface PersonaSnapshotMeta {
  id: string;
  createdAt: string;
  kind: SnapshotKind;
  reason: string;
  summary?: string;
  intimacy: number;
  memoriesLength: number;
  personaLength: number;
  correctionsCount: number;
}

export interface PersonaSoulBundle {
  schemaVersion: 1;
  exportedAt: string;
  persona: PersonaRecord;
  conversations: ConversationMessage[];
  /** 聊天太多、超出导入体积上限时，没装进来的更早消息条数 */
  omittedOlderMessages?: number;
  snapshots?: PersonaSnapshot[];
}

export interface MomentComment {
  id: string;
  authorName: string;
  authorSlug?: string;
  isUser: boolean;
  content: string;
  replyToName?: string;
  /** 你的评论是回复哪个角色的 */
  replyToSlug?: string;
  createdAt: string;
}

/** 排好还没到点的互动 */
export interface MyMomentReaction {
  slug: string;
  kind: 'like' | 'comment';
  at: string;
}

/** 你发的一条朋友圈 */
export interface MyMoment {
  id: string;
  content: string;
  imageUrl?: string;
  /** 照片拍了什么 */
  photoNote?: string;
  visibleTo: 'all' | string[];
  likes: Array<{ slug: string; name: string }>;
  comments: MomentComment[];
  pending: MyMomentReaction[];
  createdAt: string;
}

export type MomentTopic =
  | 'travel'
  | 'scenery'
  | 'food'
  | 'selfie'
  | 'daily'
  | 'night';

export interface MomentPost {
  id: string;
  authorSlug: string;
  authorName: string;
  content: string;
  images: string[];
  imageCaptions?: string[];
  location?: string;
  mood?: string;
  topic?: MomentTopic;
  likedByUser: boolean;
  likes: string[];
  comments: MomentComment[];
  createdAt: string;
}

export type SceneAssetCategory = 'room' | 'location' | 'environment';

export interface SceneAsset {
  id: string;
  name: string;
  category: SceneAssetCategory;
  imageUrl: string;
  description: string;
  keywords: string[];
  createdAt: string;
}

/** 每个角色与用户的长对话记忆：滚动摘要 + 待跟进的事（存在角色目录的 memory-state.json） */
export interface ConversationMemoryState {
  summary?: import('@/lib/persona/conversation-summary').ConversationSummaryState;
  pendingTopics?: import('@/lib/persona/pending-topics').PendingTopic[];
  /** 相处回顾里 TA 写的一句话，按月份（2026-12）存 */
  recaps?: Record<string, RecapNote>;
}

export interface RecapNote {
  text: string;
  at: string;
}

/** 一个群的长期记忆，只在这个群里用 */
export type GroupMemoryState = Pick<ConversationMemoryState, 'summary'>;

/** 世界设定：角色生活里反复出现的地点、物品、宠物、人物（自动从聊天/朋友圈/照片里归纳） */
export type WorldEntryKind = 'place' | 'object' | 'pet' | 'person';
/** candidate：待你确认；confirmed：已收录（会用于聊天与拍照）；dismissed：你忽略过，不再提示 */
export type WorldEntryStatus = 'candidate' | 'confirmed' | 'dismissed';

export interface WorldEntrySource {
  type: 'chat' | 'moment' | 'photo' | 'manual';
  snippet: string;
  at: string;
}

export interface WorldEntry {
  id: string;
  kind: WorldEntryKind;
  name: string;
  description: string;
  keywords: string[];
  status: WorldEntryStatus;
  /** 被提到的次数（不同轮次累计），达到阈值自动收录 */
  mentionCount: number;
  sources: WorldEntrySource[];
  /** 地点的参考照片（在这里拍的第一张照片），并同步成固定场景资产 */
  imageUrl?: string;
  sceneAssetId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorldState {
  entries: WorldEntry[];
  /** 上次归纳到的消息 id，下次只看之后的新消息 */
  lastExtractedMessageId?: string;
  lastExtractedAt?: string;
}
