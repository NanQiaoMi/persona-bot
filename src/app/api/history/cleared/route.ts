import { NextResponse } from 'next/server';
import { messagePreviewText } from '@/lib/chat/preview';
import { storageRepo } from '@/lib/storage/repository';

export const dynamic = 'force-dynamic';

function fail(status: number, error: string) {
  return NextResponse.json({ success: false, error }, { status });
}

/** 列出 7 天内清空过、还能恢复的聊天：?slug= 或 ?groupId= */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const groupId = searchParams.get('groupId')?.trim();
    const slug = searchParams.get('slug')?.trim();
    const group = groupId ? await storageRepo.getGroup(groupId) : null;
    const persona = !groupId && slug ? await storageRepo.getPersona(slug) : null;
    if (!group && !persona) return fail(404, '聊天不存在');
    const items = group
      ? await storageRepo.listClearedGroupConversations(group.id)
      : await storageRepo.listClearedConversations(persona!.slug);
    return NextResponse.json({ success: true, items }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('List cleared history error:', error);
    return fail(500, '读取清空记录失败');
  }
}

/** 恢复一份清空过的聊天：{ slug | groupId, id } */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const id = typeof body?.id === 'string' ? body.id : '';
    const groupId = typeof body?.groupId === 'string' ? body.groupId.trim() : '';
    const slug = typeof body?.slug === 'string' ? body.slug.trim() : '';
    if (!id || (!groupId && !slug)) return fail(400, '缺少参数');

    if (groupId) {
      const group = await storageRepo.getGroup(groupId);
      if (!group) return fail(404, '聊天不存在');
      if (!(await storageRepo.restoreGroupConversation(group.id, id))) return fail(404, '这份记录已经不在了');
      const last = (await storageRepo.getGroupConversation(group.id, 1)).at(-1);
      await storageRepo.updateGroup(group.id, { lastMessage: last ? messagePreviewText(last).slice(0, 60) : '' });
    } else {
      const persona = await storageRepo.getPersona(slug);
      if (!persona) return fail(404, '聊天不存在');
      if (!(await storageRepo.restoreConversation(persona.slug, id))) return fail(404, '这份记录已经不在了');
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Restore history error:', error);
    return fail(500, '恢复失败');
  }
}
