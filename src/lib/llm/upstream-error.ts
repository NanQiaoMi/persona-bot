/** 模型接口出错时：判断是哪一类问题，并给出用户能照着做的排查提示 */
export type DegradedReason =
  | 'no_key'
  | 'unreachable'
  | 'auth_failed'
  | 'model_not_found'
  | 'bad_endpoint'
  | 'rate_limited'
  | 'timeout'
  | 'aborted'
  | 'upstream_error';

export class UpstreamLlmError extends Error {
  readonly status?: number;
  readonly modelNotFound: boolean;

  /** body 只用来判断原因，不进错误信息，避免把上游返回的内容带到日志或界面 */
  constructor(message: string, status?: number, body = '') {
    super(message);
    this.name = 'UpstreamLlmError';
    this.status = status;
    this.modelNotFound = isModelNotFoundBody(status, body);
  }
}

function isModelNotFoundBody(status: number | undefined, body: string): boolean {
  if (/model_not_found/i.test(body)) return true;
  if (status !== 400 && status !== 404 && status !== 422) return false;
  return (
    /(?:unknown|invalid|unsupported|no such) model/i.test(body) ||
    /(?:model|模型)[^\n]{0,80}?(?:not found|not exist|not supported|not available|不存在|不支持|未找到)/i.test(body)
  );
}

const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function isUnreachable(err: Error): boolean {
  const cause = err.cause as { code?: unknown } | undefined;
  return typeof cause?.code === 'string' && UNREACHABLE_CODES.has(cause.code);
}

export function classifyUpstreamError(err: unknown, signal?: AbortSignal): DegradedReason {
  if (signal?.aborted) return 'aborted';
  if (err instanceof UpstreamLlmError && typeof err.status === 'number') {
    if (err.modelNotFound) return 'model_not_found';
    if (err.status === 401 || err.status === 403) return 'auth_failed';
    if (err.status === 404 || err.status === 405) return 'bad_endpoint';
    if (err.status === 429) return 'rate_limited';
    if (err.status === 408 || err.status === 504) return 'timeout';
    return 'upstream_error';
  }
  if (err instanceof Error) {
    if (isUnreachable(err)) return 'unreachable';
    if (err.name === 'TimeoutError' || /timeout|timed out/i.test(err.message)) {
      return 'timeout';
    }
    if (err.name === 'AbortError') {
      return 'aborted';
    }
    if (/\b(401|403)\b/.test(err.message)) return 'auth_failed';
    if (/\b429\b/.test(err.message)) return 'rate_limited';
  }
  return 'upstream_error';
}

const OFFLINE_SUFFIX = '这次先用离线回复顶上。';

/** 重新生成没成功、原来的回复会留着时，改用这句结尾，免得让人以为原回复被换掉了 */
export function keptReplyNotice(notice: string): string {
  return notice.replace(OFFLINE_SUFFIX, '原来的回复还在，没有改动。');
}

/** 改了重发没成功：原话和旧回复都没动 */
export function keptEditNotice(notice: string | undefined): string {
  const kept = '原话和原来的回复都还在，没有改动。';
  return notice?.includes(OFFLINE_SUFFIX) ? notice.replace(OFFLINE_SUFFIX, kept) : `没连上模型，${kept}`;
}

export function degradedNoticeForReason(
  reason: DegradedReason,
  llm: { baseUrl: string; model: string; isLocalGateway: boolean }
): string {
  const suffix = OFFLINE_SUFFIX;
  switch (reason) {
    case 'no_key':
      return '当前未配置模型 API Key，正在使用离线演示模式回复';
    case 'unreachable':
      return llm.isLocalGateway
        ? `连不上本地网关（${hostOf(llm.baseUrl)}）。请确认网关程序已经打开、端口没填错。${suffix}`
        : `连不上模型服务（${hostOf(llm.baseUrl)}）。请检查网络，以及设置里的接口地址。${suffix}`;
    case 'auth_failed':
      return llm.isLocalGateway
        ? `本地网关拒绝了请求。请确认网关里已登录，并检查设置里的 API Key。${suffix}`
        : `API Key 不对、已过期或没有权限。请到设置里重新填写。${suffix}`;
    case 'model_not_found':
      return `找不到模型「${llm.model.slice(0, 60)}」。请到设置里换一个可用的模型。${suffix}`;
    case 'bad_endpoint':
      return `模型服务能连上，但接口地址不对。请检查设置里的接口地址，一般以 /v1 结尾。${suffix}`;
    case 'rate_limited':
      return `请求太频繁或额度用完了，模型服务暂时限流。等一两分钟再试；一直这样就检查账号额度。${suffix}`;
    case 'timeout':
      return `模型响应超时。可以稍后重试，经常超时就换一个更快的模型。${suffix}`;
    case 'aborted':
      return '连接已中断，已停止上游模型生成';
    default:
      return `模型服务出了点问题，稍后再试。${suffix}`;
  }
}

/** 只取主机和端口：地址里万一带了账号密码或参数，也不显示出来 */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '地址格式不对';
  }
}

/** 重试解决不了、需要去设置里改的问题 */
export function needsSettingsFix(reason?: string): boolean {
  return (
    reason === 'unreachable' ||
    reason === 'auth_failed' ||
    reason === 'model_not_found' ||
    reason === 'bad_endpoint'
  );
}
