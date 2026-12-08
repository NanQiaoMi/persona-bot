import { NextResponse } from 'next/server';
import { maskSecret } from '@/lib/auth/crypto';
import { withOptionalAuth } from '@/lib/auth/middleware';
import {
  BodyTooLargeError,
  InvalidJsonBodyError,
  readJsonWithLimit,
} from '@/lib/http/body-limit';
import { validateOutboundGatewayUrl } from '@/lib/security/url-guard';
import { storageRepo } from '@/lib/storage/repository';
import type { RuntimeSettings } from '@/lib/storage/types';

const MAX_SETTINGS_BODY_BYTES = 64 * 1024;

const ALLOWED_LLM_PROVIDERS = new Set<RuntimeSettings['llmProvider']>([
  'local_gateway',
  'xai',
  'deepseek',
  'openai',
  'ollama',
  'custom',
]);

const ALLOWED_SEARCH_PROVIDERS = new Set<RuntimeSettings['searchProvider']>([
  'gateway',
  'builtin',
  'tavily',
  'serper',
]);

const ALLOWED_THEMES = new Set<RuntimeSettings['theme']>(['dark', 'light']);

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

export const GET = withOptionalAuth(async () => {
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
});

export const PUT = withOptionalAuth(async (request) => {
  try {
    const raw = await readJsonWithLimit<unknown>(request, MAX_SETTINGS_BODY_BYTES);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return NextResponse.json(
        { success: false, error: '配置请求体必须为 JSON 对象' },
        { status: 400 }
      );
    }

    const body = raw as Record<string, unknown>;
    const patch: Partial<RuntimeSettings> = {};

    if (typeof body.llmProvider === 'string') {
      if (!ALLOWED_LLM_PROVIDERS.has(body.llmProvider as RuntimeSettings['llmProvider'])) {
        return NextResponse.json(
          { success: false, error: '不支持的模型服务商类型' },
          { status: 400 }
        );
      }
      patch.llmProvider = body.llmProvider as RuntimeSettings['llmProvider'];
    }

    if (typeof body.llmBaseUrl === 'string') {
      const check = validateOutboundGatewayUrl(body.llmBaseUrl);
      if (!check.ok) {
        return NextResponse.json({ success: false, error: check.error }, { status: 400 });
      }
      patch.llmBaseUrl = check.normalized;
    }

    if (typeof body.llmModel === 'string') {
      patch.llmModel = body.llmModel.trim();
    }

    if (typeof body.imageModel === 'string') {
      patch.imageModel = body.imageModel.trim();
    }

    if (typeof body.enableAutoSticker === 'boolean') {
      patch.enableAutoSticker = body.enableAutoSticker;
    }

    if (typeof body.enableAutoPhoto === 'boolean') {
      patch.enableAutoPhoto = body.enableAutoPhoto;
    }

    if (typeof body.searchProvider === 'string') {
      if (
        !ALLOWED_SEARCH_PROVIDERS.has(
          body.searchProvider as RuntimeSettings['searchProvider']
        )
      ) {
        return NextResponse.json(
          { success: false, error: '不支持的搜索引擎类型' },
          { status: 400 }
        );
      }
      patch.searchProvider = body.searchProvider as RuntimeSettings['searchProvider'];
    }

    if (typeof body.searchGatewayUrl === 'string') {
      const trimmedSearchUrl = body.searchGatewayUrl.trim();
      if (trimmedSearchUrl) {
        const check = validateOutboundGatewayUrl(trimmedSearchUrl);
        if (!check.ok) {
          return NextResponse.json({ success: false, error: check.error }, { status: 400 });
        }
        patch.searchGatewayUrl = check.normalized;
      } else {
        patch.searchGatewayUrl = '';
      }
    }

    if (typeof body.defaultThinkMode === 'boolean') {
      patch.defaultThinkMode = body.defaultThinkMode;
    }

    if (typeof body.defaultDeepSearch === 'boolean') {
      patch.defaultDeepSearch = body.defaultDeepSearch;
    }

    if (typeof body.autoVoicePlayback === 'boolean') {
      patch.autoVoicePlayback = body.autoVoicePlayback;
    }

    if (typeof body.theme === 'string') {
      if (!ALLOWED_THEMES.has(body.theme as RuntimeSettings['theme'])) {
        return NextResponse.json(
          { success: false, error: '不支持的主题类型' },
          { status: 400 }
        );
      }
      patch.theme = body.theme as RuntimeSettings['theme'];
    }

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
});
