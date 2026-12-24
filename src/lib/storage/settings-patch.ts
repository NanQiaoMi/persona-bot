import { parseAboutMe } from '@/lib/persona/about-me';
import { parseBackgroundNotify } from '@/lib/proactive/background-notify';
import { parseBackgroundLimits } from '@/lib/usage/types';
import { validateOutboundGatewayUrl } from '@/lib/security/url-guard';
import type { RuntimeSettings } from '@/lib/storage/types';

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

/** 校验并取出设置里的非密钥字段（保存设置与恢复备份共用）。没提供的字段不出现在结果里 */
export function parseSettingsFields(
  body: Record<string, unknown>
): { patch: Partial<RuntimeSettings> } | { error: string } {
  const patch: Partial<RuntimeSettings> = {};

  if (typeof body.llmProvider === 'string') {
    if (!ALLOWED_LLM_PROVIDERS.has(body.llmProvider as RuntimeSettings['llmProvider'])) {
      return { error: '不支持的模型服务商类型' };
    }
    patch.llmProvider = body.llmProvider as RuntimeSettings['llmProvider'];
  }

  if (typeof body.llmBaseUrl === 'string') {
    const check = validateOutboundGatewayUrl(body.llmBaseUrl);
    if (!check.ok) {
      return { error: check.error };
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
      return { error: '不支持的搜索引擎类型' };
    }
    patch.searchProvider = body.searchProvider as RuntimeSettings['searchProvider'];
  }

  if (typeof body.searchGatewayUrl === 'string') {
    const trimmedSearchUrl = body.searchGatewayUrl.trim();
    if (trimmedSearchUrl) {
      const check = validateOutboundGatewayUrl(trimmedSearchUrl);
      if (!check.ok) {
        return { error: check.error };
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

  if (typeof body.autoBackup === 'boolean') {
    patch.autoBackup = body.autoBackup;
  }

  if (typeof body.theme === 'string') {
    if (!ALLOWED_THEMES.has(body.theme as RuntimeSettings['theme'])) {
      return { error: '不支持的主题类型' };
    }
    patch.theme = body.theme as RuntimeSettings['theme'];
  }

  if (body.backgroundNotify !== undefined) {
    const parsed = parseBackgroundNotify(body.backgroundNotify);
    if (!parsed) return { error: '后台提醒的设置不正确' };
    patch.backgroundNotify = parsed;
  }

  if (body.backgroundLimits !== undefined) {
    const parsed = parseBackgroundLimits(body.backgroundLimits);
    if (!parsed) return { error: '后台调用的设置不正确' };
    patch.backgroundLimits = parsed;
  }

  if (body.aboutMe !== undefined) {
    const parsed = parseAboutMe(body.aboutMe);
    if (!parsed) return { error: '「关于我」的内容不正确' };
    patch.aboutMe = parsed;
  }

  return { patch };
}
