import { NextResponse } from 'next/server';
import { BodyTooLargeError, InvalidJsonBodyError, readJsonWithLimit } from '@/lib/http/body-limit';
import type { ChatFormat } from '@/lib/parsers';
import {
  appendChatLogToPersona,
  deleteCorpus,
  loadCorpus,
  toCorpusSummary,
} from '@/lib/persona/corpus';

export const dynamic = 'force-dynamic';

const HEARTBEAT_INTERVAL_MS = 15000;
const MAX_BODY_BYTES = 20 * 1024 * 1024;

interface AppendBody {
  chatLogText?: unknown;
  targetSpeaker?: unknown;
  selfName?: unknown;
  chatLogFilenames?: unknown;
  forceFormat?: unknown;
  dateRange?: unknown;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  return items.length > 0 ? items : undefined;
}

function asDateRange(value: unknown): { start?: string; end?: string } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as { start?: unknown; end?: unknown };
  const start = asString(raw.start);
  const end = asString(raw.end);
  return start || end ? { start, end } : undefined;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const corpus = await loadCorpus(slug);
  return NextResponse.json({
    success: true,
    exists: Boolean(corpus),
    summary: corpus ? toCorpusSummary(corpus) : null,
  });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const deleted = await deleteCorpus(slug);
  return NextResponse.json({
    success: true,
    deleted,
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;

  let body: AppendBody;
  try {
    const parsed = await readJsonWithLimit<AppendBody>(request, MAX_BODY_BYTES);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new InvalidJsonBodyError('请求参数格式有误，请刷新后重试');
    }
    body = parsed;
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return NextResponse.json({ error: err.message }, { status: 413 });
    }
    return NextResponse.json(
      { error: '请求参数格式有误，请刷新后重试' },
      { status: 400 }
    );
  }

  const chatLogText = typeof body?.chatLogText === 'string' ? body.chatLogText : '';
  if (!chatLogText.trim()) {
    return NextResponse.json(
      { error: '请先选择聊天记录文件或粘贴聊天内容' },
      { status: 400 }
    );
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
        const result = await appendChatLogToPersona(
          slug,
          {
            chatLogText,
            targetSpeaker: asString(body.targetSpeaker),
            selfName: asString(body.selfName),
            chatLogFilenames: asStringArray(body.chatLogFilenames),
            forceFormat: asString(body.forceFormat) as ChatFormat | undefined,
            dateRange: asDateRange(body.dateRange),
          },
          {
            signal: abortController.signal,
            onStage: (stage) => sendEvent('stage', stage),
            onWarning: (message) => sendEvent('warning', { message }),
          }
        );

        sendEvent('done', {
          success: true,
          slug: result.persona.slug,
          persona: result.persona,
          snapshot: result.snapshot,
          isLiveLLM: result.isLiveLLM,
          addedTargetCount: result.addedTargetCount,
          duplicateCount: result.duplicateCount,
          corpusSummary: result.corpusSummary,
          chatStats: {
            totalCount: result.corpusSummary.total,
            targetCount: result.corpusSummary.targetText,
            participants: [],
            topCatchphrases: result.corpusSummary.catchphrases.map((c) => c.phrase),
          },
          stageLog: result.stageLog,
          warnings: result.warnings,
        });
      } catch (error) {
        const aborted =
          abortController.signal.aborted ||
          (error instanceof Error && error.name === 'AbortError');
        if (!aborted) {
          const message =
            error instanceof Error && error.message
              ? error.message
              : '追加聊天记录失败，请稍后重试';
          sendEvent('error', { message });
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
