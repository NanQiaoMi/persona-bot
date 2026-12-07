import { NextResponse } from 'next/server';
import { storageRepo } from '@/lib/storage/repository';

export async function POST(request: Request) {
  try {
    const { slug, correction } = await request.json();

    if (!slug) {
      return NextResponse.json({ error: 'Slug is required' }, { status: 400 });
    }

    if (!correction) {
      return NextResponse.json(
        { error: '追加聊天记录请改用 /api/personas/[slug]/corpus' },
        { status: 400 }
      );
    }

    const updated = await storageRepo.addCorrection(slug, {
      userInput: correction.userInput || '',
      botResponse: correction.original || correction.botResponse || '',
      correction: correction.reason || correction.correction || '',
      category: correction.type || 'style',
    });
    if (!updated) {
      return NextResponse.json({ error: 'Persona not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true, persona: updated });
  } catch (error) {
    console.error('Merge API Error:', error);
    return NextResponse.json({ error: 'Failed to merge data' }, { status: 500 });
  }
}
