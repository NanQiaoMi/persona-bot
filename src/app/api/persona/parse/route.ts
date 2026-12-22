import { NextResponse } from 'next/server';
import { BodyTooLargeError, InvalidJsonBodyError, readJsonWithLimit } from '@/lib/http/body-limit';
import { type ChatFormat, decodeChatLogBytes, parseChatLog } from '@/lib/parsers';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 20 * 1024 * 1024;
const SELECTABLE_FORMATS = new Set<ChatFormat>([
  'wechat-inline',
  'wechat-block',
  'wechat-csv',
  'qq-txt',
  'imessage-txt',
  'telegram-json',
  'generic-json',
  'html',
  'loose-colon',
]);

function normalizeForceFormat(raw: unknown): ChatFormat | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim() as ChatFormat;
  return SELECTABLE_FORMATS.has(trimmed) ? trimmed : undefined;
}

function badRequest(message: string) {
  return NextResponse.json({ success: false, error: message }, { status: 400 });
}

/**
 * 只做解析，不落盘、不依赖 MongoDB / 登录态。
 * 支持 multipart/form-data（字段 file）或 JSON { text, filename }。
 */
export async function POST(request: Request) {
  try {
    const contentType = request.headers.get('content-type') || '';
    let text = '';
    let filename: string | undefined;
    let forceFormat: ChatFormat | undefined;

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof File)) return badRequest('没有收到聊天记录文件，请重新选择');
      if (file.size > MAX_BYTES) {
        return NextResponse.json(
          { success: false, error: '文件超过 20MB，请先裁剪聊天记录再导入' },
          { status: 413 }
        );
      }
      filename = file.name || undefined;
      forceFormat = normalizeForceFormat(form.get('forceFormat'));
      const buf = await file.arrayBuffer();
      text = decodeChatLogBytes(buf);
    } else {
      let body: { text?: unknown; filename?: unknown; forceFormat?: unknown } | null = null;
      try {
        body = await readJsonWithLimit<{ text?: unknown; filename?: unknown; forceFormat?: unknown }>(
          request,
          MAX_BYTES
        );
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          return NextResponse.json(
            { success: false, error: '内容超过 20MB，请先裁剪聊天记录再导入' },
            { status: 413 }
          );
        }
        if (err instanceof InvalidJsonBodyError) {
          return badRequest('请求格式不对：请上传文件，或用 JSON 传 { text }');
        }
        throw err;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return badRequest('请求格式不对：请上传文件，或用 JSON 传 { text }');
      }
      text = typeof body.text === 'string' ? body.text : '';
      filename = typeof body.filename === 'string' ? body.filename : undefined;
      forceFormat = normalizeForceFormat(body.forceFormat);
      if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
        return NextResponse.json(
          { success: false, error: '内容超过 20MB，请先裁剪聊天记录再导入' },
          { status: 413 }
        );
      }
    }

    if (!text.trim()) return badRequest('聊天记录是空的，请确认导出的文件内容');

    const result = parseChatLog(text, { filename, forceFormat });
    if (result.messages.length === 0) {
      return NextResponse.json({
        success: false,
        error: result.warnings[0] || '没有解析出聊天消息，请确认导出格式',
        format: result.format,
        confidence: result.confidence,
        warnings: result.warnings,
        totalCount: 0,
        participants: [],
        dateRange: result.dateRange,
        preview: [],
      });
    }

    return NextResponse.json({
      success: true,
      format: result.format,
      confidence: result.confidence,
      participants: result.participants,
      dateRange: result.dateRange,
      warnings: result.warnings,
      totalCount: result.messages.length,
      preview: result.messages.slice(0, 30).map((message) => ({
        id: message.id,
        sender: message.sender,
        content: message.content,
        timestamp: message.hasTimestamp ? message.timestamp.toISOString() : null,
        type: message.type,
        isSystem: message.isSystem,
      })),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : '未知错误';
    return NextResponse.json(
      { success: false, error: `解析失败：${detail}` },
      { status: 500 }
    );
  }
}
