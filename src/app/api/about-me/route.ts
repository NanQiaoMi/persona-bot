import { NextResponse } from 'next/server';
import { EMPTY_ABOUT_ME, parseAboutMeInfo } from '@/lib/persona/about-me';
import { storageRepo } from '@/lib/storage/repository';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({ success: true, aboutMe: (await storageRepo.getSettings()).aboutMe ?? EMPTY_ABOUT_ME });
}

/** { info } 改内容；{ slug, shared } 决定某个角色能不能知道 */
export async function PUT(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const info = body?.info === undefined ? undefined : parseAboutMeInfo(body.info);
    const slug = typeof body?.slug === 'string' && typeof body.shared === 'boolean' ? body.slug : undefined;
    if (info === null || (info === undefined && !slug)) {
      return NextResponse.json({ success: false, error: '内容不正确' }, { status: 400 });
    }
    if (slug && !(await storageRepo.getPersona(slug))) {
      return NextResponse.json({ success: false, error: '角色不存在' }, { status: 404 });
    }
    const saved = await storageRepo.saveSettings(({ aboutMe = EMPTY_ABOUT_ME }) => {
      const others = aboutMe.sharedWith.filter((s) => s !== slug);
      return {
        aboutMe: {
          info: info ?? aboutMe.info,
          sharedWith: slug && body.shared ? [...others, slug] : others,
        },
      };
    });
    return NextResponse.json({ success: true, aboutMe: saved.aboutMe });
  } catch (error) {
    console.error('About me save error:', error);
    return NextResponse.json({ success: false, error: '没存上，请再试一次' }, { status: 500 });
  }
}
