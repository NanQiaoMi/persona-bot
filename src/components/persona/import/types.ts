import type { ChatFormat, ParticipantSummary } from '@/lib/parsers';
import type { CorpusSummaryPayload } from '@/lib/persona/corpus';
import type { PersonaRecord, PersonaSnapshot } from '@/lib/storage/types';

export type WizardStep = 'source' | 'confirm' | 'distill';

export interface AppendWizardContext {
  slug: string;
  personaName: string;
  defaultTargetName?: string;
}

export interface ParseApiResponse {
  success: boolean;
  error?: string;
  format: ChatFormat;
  confidence: number;
  participants: ParticipantSummary[];
  dateRange: { start: string | null; end: string | null };
  warnings: string[];
  totalCount: number;
  preview: Array<{
    id: string;
    sender: string;
    content: string;
    timestamp: string | null;
    type: string;
    isSystem: boolean;
  }>;
}

export interface DistillStageItem {
  id: string;
  label: string;
  status: 'running' | 'done' | 'skipped' | 'failed';
  ms: number;
  detail?: string;
}

export interface DistillDonePayload {
  success: boolean;
  slug: string;
  persona: PersonaRecord;
  isLiveLLM: boolean;
  addedTargetCount?: number;
  duplicateCount?: number;
  snapshot?: PersonaSnapshot | null;
  corpusSummary?: CorpusSummaryPayload;
  chatStats?: {
    totalCount: number;
    targetCount: number;
    participants: string[];
    topCatchphrases: string[];
  };
  stages?: {
    aiProfile: string;
    analysis: string;
    persona: string;
    memories: string;
  };
  stageLog: DistillStageItem[];
  warnings: string[];
  summary?: {
    name: string;
    mbti: string;
    attachment: string;
    tags: string[];
  };
}
