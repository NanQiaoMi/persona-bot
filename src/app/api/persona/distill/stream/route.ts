import { BodyTooLargeError, InvalidJsonBodyError, readJsonWithLimit } from '@/lib/http/body-limit';
import { type ChatFormat } from '@/lib/parsers';
import { distillPersona } from '@/lib/persona/distiller';
import { PersonaMode } from '@/lib/storage/types';

export const dynamic = 'force-dynamic';

const HEARTBEAT_INTERVAL_MS = 15000;
const MAX_BODY_BYTES = 20 * 1024 * 1024;

interface DistillStreamBody {
  name?: unknown;
  basicInfo?: unknown;
  personalityInfo?: unknown;
  chatLogText?: unknown;
  targetSpeaker?: unknown;
  selfName?: unknown;
  chatLogFilenames?: unknown;
  forceFormat?: unknown;
  dateRange?: unknown;
  defaultMode?: unknown;
  avatarEmoji?: unknown;
  ensureUniqueSlug?: unknown;
  basicPersonality?: unknown;
  appearanceAnchor?: unknown;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  return items.length > 0 ? items : undefined;
}

function asDateRange(value: unknown): { start?: string; end?: string } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as { start?: unknown; end?: unknown };
  const start = asString(raw.start);
  const end = asString(raw.end);
  return start || end ? { start, end } : undefined;
}

export async function POST(request: Request) {
  let body: DistillStreamBody;
  try {
    const parsed = await readJsonWithLimit<DistillStreamBody>(request, MAX_BODY_BYTES);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new InvalidJsonBodyError('请求参数格式有误，请刷新后重试');
    }
    body = parsed;
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: 413,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ error: '请求参数格式有误，请刷新后重试' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name) {
    return new Response(JSON.stringify({ error: '请先填写角色名称' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const encoder = new TextEncoder();
  const abortController = new AbortController();
  const handleRequestAbort = () => {
    abortController.abort();
  };
  if (request.signal.aborted) {
    abortController.abort();
  } else {
    request.signal.addEventListener('abort', handleRequestAbort, { once: true });
  }

  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const enqueueRaw = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
          abortController.abort();
        }
      };

      const sendEvent = (event: string, data: unknown) => {
        if (closed || abortController.signal.aborted) return;
        enqueueRaw(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const heartbeat = setInterval(() => {
        enqueueRaw(': ping\n\n');
      }, HEARTBEAT_INTERVAL_MS);

      try {
        const result = await distillPersona(
          {
            name,
            basicInfo: asString(body.basicInfo),
            personalityInfo: asString(body.personalityInfo),
            chatLogText: typeof body.chatLogText === 'string' ? body.chatLogText : undefined,
            targetSpeaker: asString(body.targetSpeaker),
            selfName: asString(body.selfName),
            chatLogFilenames: asStringArray(body.chatLogFilenames),
            forceFormat: asString(body.forceFormat) as ChatFormat | undefined,
            dateRange: asDateRange(body.dateRange),
            defaultMode: asString(body.defaultMode) as PersonaMode | undefined,
            avatarEmoji: asString(body.avatarEmoji),
            ensureUniqueSlug: body.ensureUniqueSlug !== false,
            basicPersonality: asString(body.basicPersonality),
            appearanceAnchor: asString(body.appearanceAnchor),
          },
          {
            signal: abortController.signal,
            onStage: (stage) => {
              sendEvent('stage', stage);
            },
            onWarning: (message) => {
              sendEvent('warning', { message });
            },
          }
        );

        sendEvent('done', {
          success: true,
          slug: result.persona.slug,
          persona: result.persona,
          isLiveLLM: result.isLiveLLM,
          chatStats: result.chatStats,
          stages: result.stages,
          stageLog: result.stageLog,
          warnings: result.warnings,
          summary: {
            name: result.persona.name,
            mbti: result.persona.profile.mbti || '',
            attachment: result.persona.profile.attachment || '',
            tags: result.persona.profile.personalityTags,
          },
        });
      } catch (error) {
        const aborted =
          abortController.signal.aborted ||
          (error instanceof Error && error.name === 'AbortError');
        if (!aborted) {
          const detail = error instanceof Error && error.message ? error.message : '蒸馏失败，请稍后重试';
          sendEvent('error', { message: detail });
        }
      } finally {
        clearInterval(heartbeat);
        request.signal.removeEventListener('abort', handleRequestAbort);
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // 连接已关闭
          }
        }
      }
    },
    cancel() {
      closed = true;
      abortController.abort();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
