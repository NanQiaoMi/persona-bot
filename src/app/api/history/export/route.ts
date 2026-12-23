import { NextResponse } from 'next/server';
import { historyToMarkdown } from '@/lib/chat/history-query';
import { loadHistory } from '@/lib/chat/history-source';

export const dynamic = 'force-dynamic';

function validTimeZone(tz: string | null): string | undefined {
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/** 导出完整聊天：format=md 便于阅读，format=json 保留全部字段。只生成下载文件，不经过任何外部服务 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const history = await loadHistory(searchParams);
    if (!history) return NextResponse.json({ success: false, error: '聊天不存在' }, { status: 404 });
    const json = searchParams.get('format') === 'json';
    const { title, messages } = history;
    const body = json
      ? JSON.stringify({ title, exportedAt: new Date().toISOString(), messages }, null, 2)
      : historyToMarkdown(messages, title, validTimeZone(searchParams.get('tz')));
    const ext = json ? 'json' : 'md';
    return new NextResponse(body, {
      headers: {
        'Content-Type': `${json ? 'application/json' : 'text/markdown'}; charset=utf-8`,
        'Content-Disposition': `attachment; filename="chat.${ext}"; filename*=UTF-8''${encodeURIComponent(`${title}-聊天记录.${ext}`)}`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error('Export history error:', error);
    return NextResponse.json({ success: false, error: '导出失败' }, { status: 500 });
  }
}
