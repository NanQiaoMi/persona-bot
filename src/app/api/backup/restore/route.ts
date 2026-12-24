import { NextResponse } from 'next/server';
import { deleteAutoBackup, getAutoBackupStatus, inspectAutoBackup } from '@/lib/backup/auto-backup';
import {
  applyRestore,
  BackupError,
  cancelRestore,
  getBackupSummary,
  inspectBackup,
  listRollbacks,
  MAX_CHUNK_BYTES,
  receiveChunk,
  undoRestore,
} from '@/lib/backup/backup';
import { BodyTooLargeError, InvalidJsonBodyError, readBytesWithLimit, readJsonWithLimit } from '@/lib/http/body-limit';

export const dynamic = 'force-dynamic';

function failure(error: unknown, fallback: string) {
  if (error instanceof BackupError || error instanceof BodyTooLargeError || error instanceof InvalidJsonBodyError) {
    return NextResponse.json({ success: false, error: error.message }, { status: error.status });
  }
  console.error('Backup restore error:', error);
  return NextResponse.json({ success: false, error: fallback }, { status: 500 });
}

export async function GET() {
  try {
    return NextResponse.json({
      success: true,
      summary: await getBackupSummary(),
      rollbacks: await listRollbacks(),
      auto: await getAutoBackupStatus(),
    });
  } catch (error) {
    return failure(error, '读取备份信息失败');
  }
}

/** 上传一块备份文件；第一块不带 id */
export async function PUT(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const chunk = await readBytesWithLimit(request, MAX_CHUNK_BYTES);
    const result = await receiveChunk(params.get('id'), Number(params.get('offset')), Buffer.from(chunk));
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return failure(error, '上传失败，没有改动任何数据');
  }
}

export async function POST(request: Request) {
  let action: unknown;
  try {
    const body = await readJsonWithLimit<{ action?: unknown; id?: unknown; settings?: unknown; items?: unknown }>(request, 256 * 1024);
    const id = typeof body?.id === 'string' ? body.id : '';
    action = body?.action;
    switch (action) {
      case 'inspect':
        return NextResponse.json({ success: true, preview: await inspectBackup(id) });
      case 'inspect-auto':
        return NextResponse.json({ success: true, preview: await inspectAutoBackup(id) });
      case 'delete-auto':
        await deleteAutoBackup(id);
        return NextResponse.json({ success: true });
      case 'apply': {
        const items = body.items;
        if (items !== undefined && !(Array.isArray(items) && items.every((i) => typeof i === 'string'))) {
          return NextResponse.json({ success: false, error: '选择的内容不正确' }, { status: 400 });
        }
        return NextResponse.json({
          success: true,
          rollbackId: await applyRestore(id, { settings: body.settings === true, items }),
        });
      }
      case 'undo':
        return NextResponse.json({ success: true, rollbackId: await undoRestore(id) });
      case 'cancel':
        await cancelRestore(id);
        return NextResponse.json({ success: true });
      default:
        return NextResponse.json({ success: false, error: '不支持的操作' }, { status: 400 });
    }
  } catch (error) {
    return failure(error, action === 'inspect' || action === 'inspect-auto' ? '检查备份失败，没有改动任何数据' : '操作失败，请稍后重试');
  }
}
