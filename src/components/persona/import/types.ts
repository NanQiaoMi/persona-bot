import type { ChatFormat, ParticipantSummary } from '@/lib/parsers';
import type { DistillStage } from '@/lib/persona/distiller';
import type { PersonaRecord } from '@/lib/storage/types';

export type WizardStep = 'source' | 'confirm' | 'distill';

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

export type DistillStageItem = DistillStage;

export interface DistillDonePayload {
  success: boolean;
  slug: string;
  persona: PersonaRecord;
  isLiveLLM: boolean;
  chatStats?: {
    totalCount: number;
    targetCount: number;
    participants: string[];
    topCatchphrases: string[];
  };
  stages: {
    aiProfile: string;
    analysis: string;
    persona: string;
    memories: string;
  };
  stageLog: DistillStageItem[];
  warnings: string[];
  summary: {
    name: string;
    mbti: string;
    attachment: string;
    tags: string[];
  };
}
