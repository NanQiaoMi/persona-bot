import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { MAX_DATES, parseDateInput, type PersonaDate } from '@/lib/persona/dates';
import { storageRepo } from '@/lib/storage/repository';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ slug: string }> };

const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });

async function findSlug(context: Context): Promise<string | null> {
  const slug = decodeURIComponent((await context.params).slug);
  return (await storageRepo.getPersona(slug)) ? slug : null;
}

/** 日子列表 */
export async function GET(_request: Request, context: Context) {
  const slug = await findSlug(context);
  if (!slug) return fail('角色不存在', 404);
  return NextResponse.json({ success: true, items: await storageRepo.getDates(slug) });
}

/** 添加；带 id 时是修改 */
export async function POST(request: Request, context: Context) {
  try {
    const slug = await findSlug(context);
    if (!slug) return fail('角色不存在', 404);
    const body = await request.json().catch(() => null);
    const now = new Date();
    const input = parseDateInput(body, now);
    if (typeof input === 'string') return fail(input);
    const id = typeof body?.id === 'string' ? body.id : null;
    let error = '';
    const items = await storageRepo.updateDates(slug, (current) => {
      const old = id ? current.find((d) => d.id === id) : undefined;
      if (id && !old) error = '这条已经不在了';
      else if (!id && current.length >= MAX_DATES) error = `最多记 ${MAX_DATES} 条，请先删掉一些`;
      if (error) return current;
      const sameDay = old?.kind === 'yearly' && old.month === input.month && old.day === input.day;
      const item: PersonaDate = {
        id: old?.id ?? randomUUID(),
        ...input,
        ...(old?.source ? { source: old.source } : {}),
        // 改了日期就重新算；只改名字的，今年祝福过就不再发
        ...(sameDay && old?.doneYear ? { doneYear: old.doneYear } : {}),
        createdAt: sameDay ? old!.createdAt : now.toISOString(),
      };
      return old ? current.map((d) => (d === old ? item : d)) : [...current, item];
    });
    return error ? fail(error, 409) : NextResponse.json({ success: true, items });
  } catch (error) {
    console.error('Dates save error:', error);
    return fail('没存上，请再试一次', 500);
  }
}

/** 删除：?id= */
export async function DELETE(request: Request, context: Context) {
  try {
    const slug = await findSlug(context);
    if (!slug) return fail('角色不存在', 404);
    const id = new URL(request.url).searchParams.get('id');
    const items = await storageRepo.updateDates(slug, (current) => current.filter((d) => d.id !== id));
    return NextResponse.json({ success: true, items });
  } catch (error) {
    console.error('Dates delete error:', error);
    return fail('没删掉，请再试一次', 500);
  }
}
