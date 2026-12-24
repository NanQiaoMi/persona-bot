import { NextResponse } from 'next/server';
import { maskSecret } from '@/lib/auth/crypto';
import {
  BodyTooLargeError,
  InvalidJsonBodyError,
  readJsonWithLimit,
} from '@/lib/http/body-limit';
import { storageRepo } from '@/lib/storage/repository';
import { parseSettingsFields } from '@/lib/storage/settings-patch';
import type { RuntimeSettings } from '@/lib/storage/types';

const MAX_SETTINGS_BODY_BYTES = 64 * 1024;

function isMaskedOrEmptySecret(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.includes('***') || /^\*{4,}$/.test(trimmed)) return true;
  return false;
}

function sanitizeSettingsResponse(settings: RuntimeSettings) {
  const envLlmKey =
    process.env.LLM_API_KEY && process.env.LLM_API_KEY !== 'your-api-key'
      ? process.env.LLM_API_KEY
      : '';
  const envTavilyKey = process.env.TAVILY_API_KEY?.trim() || '';
  const envSerperKey = process.env.SERPER_API_KEY?.trim() || '';

  const effectiveLlmKey = settings.llmApiKey || envLlmKey;
  const effectiveTavilyKey = settings.tavilyApiKey || envTavilyKey;
  const effectiveSerperKey = settings.serperApiKey || envSerperKey;

  return {
    ...settings,
    aboutMe: undefined,
    llmApiKey: '',
    tavilyApiKey: '',
    serperApiKey: '',
    hasConfiguredKey: Boolean(effectiveLlmKey),
    hasTavilyKey: Boolean(effectiveTavilyKey),
    hasSerperKey: Boolean(effectiveSerperKey),
    llmApiKeyMasked: effectiveLlmKey ? maskSecret(effectiveLlmKey) : '',
    tavilyApiKeyMasked: effectiveTavilyKey ? maskSecret(effectiveTavilyKey) : '',
    serperApiKeyMasked: effectiveSerperKey ? maskSecret(effectiveSerperKey) : '',
  };
}

export async function GET() {
  try {
    const settings = await storageRepo.getSettings();
    return NextResponse.json({
      success: true,
      settings: sanitizeSettingsResponse(settings),
    });
  } catch (error) {
    console.error('Get settings error:', error);
    return NextResponse.json({ error: 'Failed to load settings' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const raw = await readJsonWithLimit<unknown>(request, MAX_SETTINGS_BODY_BYTES);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return NextResponse.json(
        { success: false, error: '配置请求体必须为 JSON 对象' },
        { status: 400 }
      );
    }

    const body = raw as Record<string, unknown>;
    // 「关于我」只走自己的接口，免得设置页的旧表单盖掉授权
    delete body.aboutMe;
    const parsed = parseSettingsFields(body);
    if ('error' in parsed) {
      return NextResponse.json({ success: false, error: parsed.error }, { status: 400 });
    }
    const { patch } = parsed;

    // Secret fields: preserve existing stored key when omitted, empty, or masked;
    // clear only when explicit clear*Key flag is true.
    if (body.clearLlmApiKey === true) {
      patch.llmApiKey = '';
    } else if (typeof body.llmApiKey === 'string' && !isMaskedOrEmptySecret(body.llmApiKey)) {
      patch.llmApiKey = body.llmApiKey.trim();
    }

    if (body.clearTavilyApiKey === true) {
      patch.tavilyApiKey = '';
    } else if (
      typeof body.tavilyApiKey === 'string' &&
      !isMaskedOrEmptySecret(body.tavilyApiKey)
    ) {
      patch.tavilyApiKey = body.tavilyApiKey.trim();
    }

    if (body.clearSerperApiKey === true) {
      patch.serperApiKey = '';
    } else if (
      typeof body.serperApiKey === 'string' &&
      !isMaskedOrEmptySecret(body.serperApiKey)
    ) {
      patch.serperApiKey = body.serperApiKey.trim();
    }

    const updated = await storageRepo.saveSettings(patch);
    return NextResponse.json({
      success: true,
      settings: sanitizeSettingsResponse(updated),
    });
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 413 });
    }
    if (error instanceof InvalidJsonBodyError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    console.error('Save settings error:', error);
    return NextResponse.json({ error: 'Failed to save settings' }, { status: 500 });
  }
}
