import {
  endInflight,
  inflightKey,
  touchInflight,
  tryBeginInflight,
} from '@/lib/chat/inflight';
import { executeGroupTurn } from '@/lib/group/group-orchestrator';
import { executeMasterBotTurn } from '@/lib/grok/master-orchestrator';
import { executeGrokChatTurn, StreamEvent } from '@/lib/grok/stream-orchestrator';
import {
  BodyTooLargeError,
  InvalidJsonBodyError,
  readJsonWithLimit,
} from '@/lib/http/body-limit';
import { externalizePhotos } from '@/lib/media/user-photo';
import { rememberPhotos } from '@/lib/media/photo-note';
import { enqueueNewMediaCards } from '@/lib/media/media-jobs';
import { parseQuote } from '@/lib/chat/quote';
import { EditNotAppliedError, type EditTarget } from '@/lib/chat/edit-turn';
import type { ConversationMessage, MessageQuote, PersonaMode } from '@/lib/storage/types';

export const dynamic = 'force-dynamic';

const MAX_STREAM_BODY_BYTES = 2 * 1024 * 1024; // 2MB
const MAX_MESSAGES_COUNT = 200;
const MAX_MESSAGE_CONTENT_LENGTH = 50_000;
const MAX_MULTIMODAL_PARTS = 16;
const INFLIGHT_HEARTBEAT_MS = 30_000;

export type StreamErrorCode =
  | 'UPSTREAM_AUTH'
  | 'UPSTREAM_RATE_LIMIT'
  | 'TIMEOUT'
  | 'CHANNEL_BUSY'
  | 'INVALID_INPUT'
  | 'INTERNAL_ERROR';

export interface SafeStreamErrorPayload {
  code: StreamErrorCode;
  message: string;
  retryable: boolean;
}

function jsonErrorResponse(
  status: number,
  code: string,
  message: string,
  retryable: boolean
): Response {
  return new Response(
    JSON.stringify({ code, error: message, message, retryable }),
    { status, headers: { 'Content-Type': 'application/json' } }
  );
}

/**
 * 将任意异常映射为可安全暴露给前端的结构化错误契约，绝不透出堆栈、路径或 Key
 */
export function classifyStreamError(err: unknown): SafeStreamErrorPayload {
  const name = err instanceof Error ? err.name : '';
  const rawMessage = err instanceof Error ? err.message : '';
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  if (
    status === 401 ||
    status === 403 ||
    /\b(401|403)\b|unauthoriz|invalid[_\s-]?api[_\s-]?key|auth/i.test(rawMessage)
  ) {
    return {
      code: 'UPSTREAM_AUTH',
      message: '模型接口鉴权失败，请检查 API Key 配置后重试',
      retryable: false,
    };
  }

  if (status === 429 || /\b429\b|rate[\s_-]?limit|too many requests/i.test(rawMessage)) {
    return {
      code: 'UPSTREAM_RATE_LIMIT',
      message: '模型接口暂时触发限流，请稍后再试',
      retryable: true,
    };
  }

  if (
    name === 'TimeoutError' ||
    status === 408 ||
    status === 504 ||
    /timeout|timed out|\b(408|504)\b/i.test(rawMessage)
  ) {
    return {
      code: 'TIMEOUT',
      message: '回复生成超时，请稍后重试',
      retryable: true,
    };
  }

  if (status === 409 || /CHANNEL_BUSY/i.test(rawMessage)) {
    return {
      code: 'CHANNEL_BUSY',
      message: '当前对话仍在生成中，请稍候完成后再发送',
      retryable: true,
    };
  }

  if (
    err instanceof InvalidJsonBodyError ||
    status === 400 ||
    /角色不存在|invalid|missing/i.test(rawMessage)
  ) {
    return {
      code: 'INVALID_INPUT',
      message: '请求参数无效或目标角色不存在，请刷新后重试',
      retryable: false,
    };
  }

  return {
    code: 'INTERNAL_ERROR',
    message: '生成回复时遇到临时异常，请稍后重试',
    retryable: true,
  };
}

interface NormalizedInputMessage {
  role: 'user' | 'assistant';
  content: string;
  imageUrl?: string;
  timestamp?: string;
  quote?: MessageQuote;
}

function validateAndNormalizeMessages(
  raw: unknown
): { ok: true; messages: NormalizedInputMessage[] } | { ok: false; message: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, message: 'messages 必须是数组' };
  }
  if (raw.length > MAX_MESSAGES_COUNT) {
    return { ok: false, message: `messages 条数超过上限（最多 ${MAX_MESSAGES_COUNT} 条）` };
  }

  const normalized: NormalizedInputMessage[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: `messages[${i}] 必须是对象` };
    }
    const obj = item as Record<string, unknown>;
    if (obj.role !== 'user' && obj.role !== 'assistant') {
      return { ok: false, message: `messages[${i}].role 仅支持 user 或 assistant` };
    }

    if (obj.imageUrl !== undefined && obj.imageUrl !== null && typeof obj.imageUrl !== 'string') {
      return { ok: false, message: `messages[${i}].imageUrl 必须是字符串` };
    }
    if (obj.timestamp !== undefined && obj.timestamp !== null && typeof obj.timestamp !== 'string') {
      return { ok: false, message: `messages[${i}].timestamp 必须是字符串` };
    }

    let textContent = '';
    let derivedImageUrl = typeof obj.imageUrl === 'string' ? obj.imageUrl : undefined;

    if (typeof obj.content === 'string') {
      if (obj.content.length > MAX_MESSAGE_CONTENT_LENGTH) {
        return { ok: false, message: `messages[${i}].content 超过长度限制` };
      }
      textContent = obj.content;
    } else if (Array.isArray(obj.content)) {
      if (obj.content.length > MAX_MULTIMODAL_PARTS) {
        return { ok: false, message: `messages[${i}].content 多模态片段过多` };
      }
      const textParts: string[] = [];
      for (const part of obj.content) {
        if (!part || typeof part !== 'object' || Array.isArray(part)) {
          return { ok: false, message: `messages[${i}].content 包含非法多模态片段` };
        }
        const p = part as Record<string, unknown>;
        if (p.type === 'text' && typeof p.text === 'string') {
          textParts.push(p.text);
        } else if (
          p.type === 'image_url' &&
          p.image_url &&
          typeof p.image_url === 'object' &&
          typeof (p.image_url as { url?: unknown }).url === 'string'
        ) {
          if (!derivedImageUrl) {
            derivedImageUrl = (p.image_url as { url: string }).url;
          }
        } else {
          return { ok: false, message: `messages[${i}].content 包含不支持的片段类型` };
        }
      }
      textContent = textParts.join('\n');
      if (textContent.length > MAX_MESSAGE_CONTENT_LENGTH) {
        return { ok: false, message: `messages[${i}].content 文本总长度超过限制` };
      }
    } else {
      return { ok: false, message: `messages[${i}].content 必须是字符串或合法多模态数组` };
    }

    normalized.push({
      role: obj.role,
      content: textContent,
      imageUrl: derivedImageUrl,
      timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : undefined,
      quote: obj.role === 'user' ? parseQuote(obj.quote) : undefined,
    });
  }

  return { ok: true, messages: normalized };
}

function parseEditTarget(raw: unknown): EditTarget | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { id, at } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !id || id.length > 128) return undefined;
  return { id, at: typeof at === 'string' ? at : undefined };
}

/** 末尾连续的用户消息（连发合并后一起发来的那几条） */
function trailingUserTurns(
  messages: NormalizedInputMessage[]
): Array<Omit<NormalizedInputMessage, 'role'>> {
  const out: Array<Omit<NormalizedInputMessage, 'role'>> = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role !== 'user') break;
    out.unshift({
      content: m.content,
      imageUrl: m.imageUrl,
      timestamp: m.timestamp,
      quote: m.quote,
    });
  }
  return out.slice(-6);
}

export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await readJsonWithLimit(request, MAX_STREAM_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return jsonErrorResponse(413, 'INVALID_INPUT', err.message, false);
    }
    if (err instanceof InvalidJsonBodyError) {
      return jsonErrorResponse(400, 'INVALID_INPUT', err.message, false);
    }
    const safeErr = classifyStreamError(err);
    return jsonErrorResponse(400, safeErr.code, safeErr.message, false);
  }

  try {
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return jsonErrorResponse(400, 'INVALID_INPUT', '请求体必须是 JSON 对象', false);
    }
    const body = rawBody as Record<string, unknown>;

    const groupId = typeof body.groupId === 'string' ? body.groupId.trim() : '';
    const isGroupTurn = groupId !== '';
    const slug = typeof body.slug === 'string' ? body.slug.trim() : '';

    if (!isGroupTurn && !slug) {
      return jsonErrorResponse(400, 'INVALID_INPUT', '缺少目标角色 slug', false);
    }
    if (slug.length > 128 || groupId.length > 128) {
      return jsonErrorResponse(400, 'INVALID_INPUT', '频道标识长度超出限制', false);
    }

    let normalizedMessages: NormalizedInputMessage[] = [];
    if (!isGroupTurn || body.messages !== undefined) {
      const validation = validateAndNormalizeMessages(body.messages);
      if (!validation.ok) {
        return jsonErrorResponse(400, 'INVALID_INPUT', validation.message, false);
      }
      // 还开着的旧页面会把整张图嵌在消息里发来：先存成文件
      normalizedMessages = await externalizePhotos(validation.messages);
    }
    if (body.editOf !== undefined) {
      const last = normalizedMessages[normalizedMessages.length - 1];
      if (body.kickoff || !parseEditTarget(body.editOf) || last?.role !== 'user' || !last.content.trim()) {
        return jsonErrorResponse(400, 'INVALID_INPUT', '只能修改你说的最后一句话', false);
      }
    }

    const key = inflightKey({ slug: slug || undefined, groupId: isGroupTurn ? groupId : undefined });
    // 只有点「停止」（/api/chat/stop）才会触发
    const stopController = new AbortController();
    let token = '';
    if (key) {
      const lease = tryBeginInflight(key, isGroupTurn ? '群里有人' : '', {
        controller: stopController,
      });
      if (!lease.acquired) {
        return jsonErrorResponse(
          409,
          'CHANNEL_BUSY',
          '当前对话仍在生成中，请稍候完成后再发送',
          true
        );
      }
      token = lease.token;
    }

    const encoder = new TextEncoder();
    // 你中途切走、刷新或关页面时连接会断开：之后的推送直接丢弃并跳过打字等待，但生成与存档照常进行到底
    let clientGone = false;

    const onRequestAbort = () => {
      clientGone = true;
    };
    if (request.signal) {
      if (request.signal.aborted) {
        onRequestAbort();
      } else {
        request.signal.addEventListener('abort', onRequestAbort, { once: true });
      }
    }

    const mentionedSlug =
      typeof body.mentionedSlug === 'string' && body.mentionedSlug.trim()
        ? body.mentionedSlug.trim()
        : undefined;
    const mode = typeof body.mode === 'string' ? (body.mode as PersonaMode) : undefined;
    const thinkMode = typeof body.thinkMode === 'boolean' ? body.thinkMode : undefined;
    const deepSearch = typeof body.deepSearch === 'boolean' ? body.deepSearch : undefined;
    const requestPhoto = typeof body.requestPhoto === 'boolean' ? body.requestPhoto : undefined;
    const requestSticker = typeof body.requestSticker === 'boolean' ? body.requestSticker : undefined;
    const modelId = typeof body.modelId === 'string' ? body.modelId : undefined;
    const kickoff = Boolean(body.kickoff);
    const regenerate = body.regenerate === true;
    const editOf = parseEditTarget(body.editOf);

    const stream = new ReadableStream({
      async start(controller) {
        // 这一轮存下的消息（按 id 实时收集，用来在服务端直接开始生成照片 / 表情包）
        const collectedMessages = new Map<string, ConversationMessage>();
        const recordMessages = (msgs: ConversationMessage[]) => {
          for (const m of msgs) {
            if (m?.id) collectedMessages.set(m.id, m);
          }
        };

        const heartbeatTimer =
          key && token
            ? setInterval(() => {
                touchInflight(key, token);
              }, INFLIGHT_HEARTBEAT_MS)
            : null;
        if (heartbeatTimer && typeof heartbeatTimer.unref === 'function') {
          heartbeatTimer.unref();
        }

        const sendEvent = (event: StreamEvent) => {
          if (key && token) {
            touchInflight(key, token);
          }
          if (event.type === 'message_part' && event.message) {
            recordMessages([event.message]);
          } else if (event.type === 'done') {
            recordMessages(
              event.messages && event.messages.length > 0 ? event.messages : [event.message]
            );
          }
          if (clientGone) return;
          try {
            const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
            controller.enqueue(encoder.encode(payload));
          } catch {
            clientGone = true;
          }
        };

        try {
          const payload = {
            slug,
            mentionedSlug,
            messages: normalizedMessages,
            mode,
            thinkMode,
            deepSearch,
            requestPhoto,
            requestSticker,
            modelId,
            regenerate,
            editOf,
            shouldSkipDelays: () => clientGone || stopController.signal.aborted,
            signal: stopController.signal,
          };

          if (isGroupTurn) {
            const last =
              normalizedMessages.length > 0
                ? normalizedMessages[normalizedMessages.length - 1]
                : undefined;
            await executeGroupTurn(
              {
                groupId,
                userText: kickoff ? undefined : last?.content,
                userTurns: kickoff ? undefined : trailingUserTurns(normalizedMessages),
                imageUrl: kickoff ? undefined : last?.imageUrl,
                timestamp: last?.timestamp,
                mode,
                modelId,
                kickoff,
                regenerate,
                editOf,
                shouldSkipDelays: () => clientGone || stopController.signal.aborted,
                signal: stopController.signal,
              },
              sendEvent
            );
          } else if (slug === 'master-bot' && !mentionedSlug) {
            await executeMasterBotTurn(payload, sendEvent);
          } else {
            await executeGrokChatTurn(payload, sendEvent);
          }
        } catch (err) {
          // 你点了「停止」：不是故障，已经发出的分段保留，直接收尾
          if (stopController.signal.aborted) return;
          const safeErr =
            err instanceof EditNotAppliedError
              ? { code: err.code, message: err.message, retryable: false }
              : classifyStreamError(err);
          console.error('[chat/stream] turn execution error:', safeErr.code);
          if (!clientGone) {
            try {
              controller.enqueue(
                encoder.encode(
                  `event: error\ndata: ${JSON.stringify({ type: 'error', ...safeErr })}\n\n`
                )
              );
            } catch {
              // 连接已断开
            }
          }
        } finally {
          if (heartbeatTimer) clearInterval(heartbeatTimer);
          request.signal?.removeEventListener('abort', onRequestAbort);
          if (key && token) endInflight(key, token);
          // 照片 / 表情包由服务端开始生成：你中途切走或刷新也不会卡在「正在拍照」
          void enqueueNewMediaCards({
            slug,
            groupId: isGroupTurn ? groupId : undefined,
            messages: Array.from(collectedMessages.values()),
          }).catch(() => {});
          // 回复之后再记下你这轮发的照片拍了什么，不拖慢回复
          const photos = trailingUserTurns(normalizedMessages).flatMap((m) => m.imageUrl ?? []);
          if (photos.length > 0 && !kickoff) {
            void rememberPhotos(isGroupTurn ? { groupId } : { slug }, photos, modelId).catch(() => {});
          }
          try {
            controller.close();
          } catch {
            // 连接已断开时 close 也会报错，忽略
          }
        }
      },
      cancel() {
        clientGone = true;
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  } catch (error) {
    const safeErr = classifyStreamError(error);
    console.error('[chat/stream] request error:', safeErr.code);
    return jsonErrorResponse(500, safeErr.code, safeErr.message, safeErr.retryable);
  }
}
