import type { ChatFormat, ParticipantSummary } from '@/lib/parsers';
import type { PersonaRecord } from '@/lib/storage/types';

export const LOW_SAMPLE_THRESHOLD = 50;

export interface FormatOption {
  value: ChatFormat;
  label: string;
  hint: string;
}

export const IMPORT_FORMAT_OPTIONS: FormatOption[] = [
  {
    value: 'wechat-block',
    label: '微信导出 TXT（留痕 / WeChatMsg）',
    hint: '「时间 + 昵称」抬头一行，消息内容在下一行',
  },
  {
    value: 'wechat-inline',
    label: '微信单行 TXT',
    hint: '2024-01-01 12:00:00 昵称: 内容',
  },
  {
    value: 'wechat-csv',
    label: '微信导出 CSV',
    hint: 'WeChatMsg 导出的含 IsSender / StrContent 列 CSV',
  },
  {
    value: 'qq-txt',
    label: 'QQ 导出 TXT',
    hint: '带 QQ 号或邮箱的抬头 + 内容行',
  },
  {
    value: 'imessage-txt',
    label: 'iMessage 导出 TXT',
    hint: 'imessage-exporter 导出的分段文本',
  },
  {
    value: 'telegram-json',
    label: 'Telegram JSON',
    hint: 'Telegram Desktop 导出的 result.json',
  },
  {
    value: 'generic-json',
    label: '通用 JSON',
    hint: '消息数组或 { messages: [...] }',
  },
  {
    value: 'html',
    label: 'HTML 聊天记录',
    hint: '微信 / 聊天工具导出的网页文件',
  },
  {
    value: 'loose-colon',
    label: '纯文本对话（昵称: 内容）',
    hint: '无时间戳，每行「昵称: 内容」',
  },
];

export function getFormatLabel(format: ChatFormat): string {
  if (format === 'unknown') return '未识别格式';
  return IMPORT_FORMAT_OPTIONS.find((item) => item.value === format)?.label ?? format;
}

export function pickDefaultParticipants(participants: ParticipantSummary[]): {
  targetName: string;
  selfName: string;
} {
  if (participants.length === 0) return { targetName: '', selfName: '' };
  const targetName = participants[0].name;
  const selfName = participants.length >= 2 ? participants[1].name : '';
  return { targetName, selfName };
}

export function resolveSelfAfterTargetChange(
  participants: ParticipantSummary[],
  newTarget: string,
  currentSelf: string
): string {
  if (
    currentSelf &&
    currentSelf !== newTarget &&
    participants.some((participant) => participant.name === currentSelf)
  ) {
    return currentSelf;
  }
  return participants.find((participant) => participant.name !== newTarget)?.name ?? '';
}

export function analyzeImportParticipants(
  participants: ParticipantSummary[],
  targetName: string
): {
  isGroupChat: boolean;
  targetTextCount: number;
  isLowSample: boolean;
} {
  const target = participants.find((participant) => participant.name === targetName);
  const targetTextCount = target?.textCount ?? 0;
  return {
    isGroupChat: participants.length > 2,
    targetTextCount,
    isLowSample: Boolean(targetName) && targetTextCount < LOW_SAMPLE_THRESHOLD,
  };
}

export interface DistillDonePreview {
  catchphrases: string[];
  memories: string[];
  fewShots: Array<{ user: string; assistant: string; scene?: string }>;
}

export function extractDistillDonePreview(done: {
  persona?: PersonaRecord;
  chatStats?: { topCatchphrases?: string[] };
}): DistillDonePreview {
  const catchphrases = Array.from(
    new Set([
      ...(done.chatStats?.topCatchphrases ?? []),
      ...(done.persona?.spec?.fingerprint?.catchphrases ?? []),
    ])
  )
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8);

  const rawMemories = done.persona?.memoriesMd ?? '';
  const memories: string[] = [];
  for (const rawLine of rawMemories.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('- ') && !trimmed.startsWith('* ')) continue;
    const cleaned = trimmed
      .slice(2)
      .replace(/\*\*/g, '')
      .trim();
    if (!cleaned || cleaned === '（暂无记录）' || cleaned === '暂无记录') continue;
    memories.push(cleaned);
    if (memories.length >= 3) break;
  }

  const fewShots = (done.persona?.spec?.mind?.fewShotExamples ?? [])
    .slice(0, 2)
    .map((shot) => ({
      user: shot.user,
      assistant: shot.assistant,
      scene: shot.scene,
    }));

  return { catchphrases, memories, fewShots };
}

export interface ParsedSseEvent {
  event: string;
  data: string;
}

export function parseSseEvents(buffer: string): {
  events: ParsedSseEvent[];
  rest: string;
} {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const frames = normalized.split('\n\n');
  const rest = frames.pop() ?? '';
  const events: ParsedSseEvent[] = [];

  for (const frame of frames) {
    if (!frame.trim()) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of frame.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        event = line.slice('event:'.length).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trimStart());
      }
    }
    if (dataLines.length > 0) {
      events.push({ event, data: dataLines.join('\n') });
    }
  }

  return { events, rest };
}
