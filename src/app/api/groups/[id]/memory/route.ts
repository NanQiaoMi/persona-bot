import { NextResponse } from 'next/server';
import { saveGroupMemory } from '@/lib/group/group-memory';
import { SUMMARY_MAX_CHARS } from '@/lib/persona/summary-limit';
import { storageRepo } from '@/lib/storage/repository';
import type { GroupMemoryState } from '@/lib/storage/types';

export const dynamic = 'force-dynamic';

const view = (state: GroupMemoryState) => ({
  text: state.summary?.text ?? '',
  updatedAt: state.summary?.updatedAt ?? null,
});
const fail = (error: string, status: number, extra = {}) =>
  NextResponse.json({ success: false, error, ...extra }, { status });

/** 这个群记得的事 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const group = await storageRepo.getGroup((await context.params).id);
    if (!group) return fail('群聊不存在', 404);
    return NextResponse.json(
      { success: true, ...view(await storageRepo.getGroupMemory(group.id)) },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Get group memory error:', error);
    return fail('读取失败', 500);
  }
}

/** 修改或清空：{ text, updatedAt }，updatedAt 是读取时拿到的那个；期间有更新时返回 409 和最新内容 */
export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const group = await storageRepo.getGroup((await context.params).id);
    if (!group) return fail('群聊不存在', 404);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (typeof body?.text !== 'string') return fail('请求参数不完整', 400);
    if (body.text.trim().length > SUMMARY_MAX_CHARS) return fail(`最多 ${SUMMARY_MAX_CHARS} 个字`, 400);
    const seenAt = typeof body.updatedAt === 'string' ? body.updatedAt : null;
    const result = await saveGroupMemory(group.id, body.text, seenAt);
    if (!result.ok) return fail('这份记忆刚刚有更新', 409, view(result.state));
    return NextResponse.json({ success: true, ...view(result.state) });
  } catch (error) {
    console.error('Save group memory error:', error);
    return fail('保存失败', 500);
  }
}
