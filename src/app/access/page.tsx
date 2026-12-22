import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import AccessForm from '@/components/auth/AccessForm';
import { ACCESS_COOKIE, decideAccess, getAccessCode, safeNextPath } from '@/lib/auth/access-code';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '输入访问口令 — PersonaBot' };

export default async function AccessPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const nextPath = safeNextPath((await searchParams).next);
  const code = getAccessCode();
  const decision = decideAccess({
    host: (await headers()).get('host'),
    token: (await cookies()).get(ACCESS_COOKIE)?.value,
    code,
  });
  if (decision === 'allow') redirect(nextPath);
  return <AccessForm nextPath={nextPath} configured={Boolean(code)} />;
}
