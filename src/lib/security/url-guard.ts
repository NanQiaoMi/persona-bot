import { LOCAL_GATEWAY_BASE_URL } from '@/lib/grok/models';

export interface UrlValidationOptions {
  /** Allow localhost / 127.0.0.1 / ::1 (default true for local LLM gateways) */
  allowLoopback?: boolean;
}

export type UrlValidationResult =
  | { ok: true; url: URL; normalized: string }
  | { ok: false; error: string };

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  '100.100.100.200',
  'fd00:ec2::254',
  '0.0.0.0',
  '::',
]);

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function isLinkLocalOrMetadataHost(host: string): boolean {
  if (!host) return true;
  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  if (host.endsWith('.metadata.google.internal') || host.endsWith('.internal')) {
    if (host.includes('metadata')) return true;
  }
  // IPv4 link-local 169.254.0.0/16
  if (host.startsWith('169.254.')) return true;
  // IPv4-mapped IPv6 link-local ::ffff:169.254.* or canonical hex ::ffff:a9fe:*
  if (host.startsWith('::ffff:169.254.') || host.startsWith('::ffff:a9fe:')) return true;
  // IPv4-mapped IPv6 Alibaba metadata 100.100.100.200 (6464:64c8)
  if (host === '::ffff:100.100.100.200' || host === '::ffff:6464:64c8') return true;
  // IPv6 link-local fe80::/10
  if (/^fe[89ab][0-9a-f]:/i.test(host)) return true;
  return false;
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('127.');
}

/**
 * Validates an outbound LLM/search gateway URL against SSRF vectors:
 * - Only http: and https: protocols are allowed.
 * - Rejects empty/malformed hostnames and embedded credentials.
 * - Blocks cloud metadata endpoints and link-local addresses (169.254.0.0/16, fe80::/10, metadata.google.internal, etc.).
 */
export function validateOutboundGatewayUrl(
  rawUrl: string,
  options: UrlValidationOptions = {}
): UrlValidationResult {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: '网关地址不能为空' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '网关地址不是合法的 URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `不支持的协议：${parsed.protocol}，仅支持 http/https` };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: '网关地址不允许包含内嵌凭据' };
  }

  const host = normalizeHost(parsed.hostname);
  if (!host) {
    return { ok: false, error: '网关地址缺少有效主机名' };
  }

  if (isLinkLocalOrMetadataHost(host)) {
    return { ok: false, error: '禁止访问云元数据或链路本地地址' };
  }

  if (options.allowLoopback === false && isLoopbackHost(host)) {
    return { ok: false, error: '禁止访问本地回环地址' };
  }

  const normalized = parsed.toString().replace(/\/$/, '');
  return { ok: true, url: parsed, normalized };
}

function canonicalOrigin(url: URL): string {
  const host = normalizeHost(url.hostname);
  const canonicalHost = host === 'localhost' || host === '::1' ? '127.0.0.1' : host;
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `${url.protocol}//${canonicalHost}:${port}`;
}

/**
 * Checks whether a gateway test request is allowed to reuse the stored API key.
 * Only permits reusing stored credentials when `targetUrl` has the same origin
 * as the saved `llmBaseUrl` (or the default local gateway when no custom base URL is saved).
 */
export function canReuseStoredKeyForUrl(
  targetUrl: string,
  savedBaseUrl?: string | null
): boolean {
  const targetCheck = validateOutboundGatewayUrl(targetUrl);
  if (!targetCheck.ok) return false;

  const targetOrigin = canonicalOrigin(targetCheck.url);

  if (savedBaseUrl && savedBaseUrl.trim()) {
    const savedCheck = validateOutboundGatewayUrl(savedBaseUrl);
    if (savedCheck.ok && canonicalOrigin(savedCheck.url) === targetOrigin) {
      return true;
    }
    return false;
  }

  const defaultCheck = validateOutboundGatewayUrl(LOCAL_GATEWAY_BASE_URL);
  return defaultCheck.ok && canonicalOrigin(defaultCheck.url) === targetOrigin;
}
