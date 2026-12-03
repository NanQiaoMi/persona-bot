export interface ParsedMessage {
  id: string;
  sender: string;
  content: string;
  timestamp: Date;
  type: 'text' | 'image' | 'voice' | 'video' | 'file' | 'location' | 'sticker';
  isFromTarget: boolean;
  metadata?: Record<string, unknown>;
}

export interface ParseResult {
  messages: ParsedMessage[];
  metadata: {
    totalCount: number;
    targetCount: number;
    dateRange: {
      start: Date;
      end: Date;
    };
    participants: string[];
  };
  statistics: {
    textCount: number;
    imageCount: number;
    voiceCount: number;
    averageLength: number;
  };
}

export interface ChatParser {
  type: string;
  parse(content: string, targetName: string): ParseResult;
  validate(content: string): { valid: boolean; errors: string[] };
}

export interface ParseOptions {
  type: 'wechat' | 'imessage' | 'sms' | 'telegram' | 'whatsapp';
  targetName: string;
  startDate?: Date;
  endDate?: Date;
  includeMedia?: boolean;
}

/** 统一入口支持的聊天记录格式 */
export type ChatFormat =
  | 'wechat-inline'
  | 'wechat-block'
  | 'wechat-csv'
  | 'qq-txt'
  | 'imessage-txt'
  | 'telegram-json'
  | 'generic-json'
  | 'html'
  | 'loose-colon'
  | 'unknown';

/** 各格式解析器内部先产出的草稿消息，时间统一用毫秒数；null 表示原文没有时间 */
export interface DraftMessage {
  sender: string;
  content: string;
  at: number | null;
  type: ParsedMessage['type'];
  isSystem: boolean;
  raw?: string;
  metadata?: Record<string, unknown>;
}

export interface FormatParseResult {
  messages: DraftMessage[];
  warnings: string[];
}

export interface ChatFormatParser {
  format: ChatFormat;
  /** 用前 200 行打分，0~1；越高越像该格式 */
  sniff(sample: string, filename?: string): number;
  parse(text: string): FormatParseResult;
}

/** 统一入口产出的消息：在旧 ParsedMessage 基础上补上系统消息与时间来源标记 */
export interface ParsedChatMessage extends ParsedMessage {
  /** 原文里是否有可解析的时间；false 时 timestamp 继承上一条（没有上一条则用纪元 0） */
  hasTimestamp: boolean;
  /** 系统消息（撤回、拍一拍、入群提示等），统计与蒸馏都排除 */
  isSystem: boolean;
  /** 原始行文本，方便排查解析问题 */
  raw?: string;
}

export interface ParticipantSummary {
  name: string;
  /** 非系统消息条数 */
  count: number;
  /** 其中文本消息条数 */
  textCount: number;
  /** ISO 时间；没有时间信息时为 null */
  firstAt: string | null;
  lastAt: string | null;
  /** 最多 3 条文本示例，用于让用户确认「TA 是谁」 */
  samples: string[];
}

export interface ParseChatLogOptions {
  filename?: string;
  forceFormat?: ChatFormat;
}

export interface FormatDetection {
  format: ChatFormat;
  /** 0~1 */
  confidence: number;
  /** 中文说明，直接展示给用户 */
  reason: string;
}

export interface ParseChatLogResult {
  format: ChatFormat;
  /** 0~1 */
  confidence: number;
  /** 按时间升序；isFromTarget 此时一律 false，由调用方按选中的人填 */
  messages: ParsedChatMessage[];
  /** 按发言数降序 */
  participants: ParticipantSummary[];
  dateRange: { start: string | null; end: string | null };
  warnings: string[];
}