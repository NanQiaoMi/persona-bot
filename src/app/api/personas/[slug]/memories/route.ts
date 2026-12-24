import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { applyMemoryAction, type MemoryAction } from '@/lib/persona/memory-items';
import { ensurePersonaSpec } from '@/lib/persona/spec';
import { storageRepo } from '@/lib/storage/repository';

export const dynamic = 'force-dynamic';

function parseAction(body: unknown): MemoryAction | null {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (b.action === 'restore' || b.action === 'allow') {
    return typeof b.id === 'string' ? { action: b.action, id: b.id } : null;
  }
  if (typeof b.line !== 'number' || typeof b.raw !== 'string') return null;
  const target = { line: b.line, raw: b.raw };
  if (b.action === 'edit') return typeof b.text === 'string' ? { action: 'edit', ...target, text: b.text } : null;
  return b.action === 'delete' || b.action === 'pin' || b.action === 'unpin' ? { action: b.action, ...target } : null;
}

/** 对一条记忆做一次操作：修改、删除、标为重要、放回、允许再记。返回最新的角色资料 */
export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await context.params;
    const action = parseAction(await request.json().catch(() => null));
    if (!action) return NextResponse.json({ success: false, error: '请求内容不正确' }, { status: 400 });

    let error = '';
    let forgottenId: string | undefined;
    const persona = await storageRepo.updatePersona(decodeURIComponent(slug), (current) => {
      const spec = ensurePersonaSpec(current.personaMd, current.spec);
      const next = applyMemoryAction(
        { memoriesMd: current.memoriesMd, stats: spec.memoryStats ?? {}, forgotten: spec.forgotten ?? [] },
        action,
        new Date(),
        randomUUID
      );
      if ('error' in next) {
        error = next.error;
        return null;
      }
      if (action.action === 'delete') forgottenId = next.forgotten.at(-1)?.id;
      return {
        ...current,
        memoriesMd: next.memoriesMd,
        spec: { ...spec, memoryStats: next.stats, forgotten: next.forgotten },
        updatedAt: new Date().toISOString(),
      };
    });
    if (error) return NextResponse.json({ success: false, error, persona }, { status: 409 });
    if (!persona) return NextResponse.json({ success: false, error: '角色不存在' }, { status: 404 });
    return NextResponse.json({ success: true, persona, forgottenId });
  } catch (error) {
    console.error('Memory action error:', error);
    return NextResponse.json({ success: false, error: '没存上，请再试一次' }, { status: 500 });
  }
}
