import { NextResponse } from 'next/server';
import { withOptionalAuth, OptionalAuthRequest } from '@/lib/auth/middleware';
import { storageRepo } from '@/lib/storage/repository';
import { personaManager } from '@/lib/persona/manager';
import { contextIsolation } from '@/lib/persona/isolation';

export const POST = withOptionalAuth(
  async (
    req: OptionalAuthRequest,
    { params }: { params: Promise<{ slug: string }> }
  ) => {
    try {
      const { slug } = await params;
      const userId = req.user?.userId || 'local-user';

      const persona = await storageRepo.getPersona(slug);

      if (!persona) {
        return NextResponse.json(
          { success: false, error: { code: '3001', message: 'Persona不存在' } },
          { status: 404 }
        );
      }

      const context = await personaManager.switchPersona(
        userId,
        slug,
        persona.name,
        persona.personaMd,
        persona.emotionState as unknown as Record<string, unknown>
      );

      const isolatedContext = contextIsolation.createContext(userId, slug);

      const emotionState = context.emotionEngine.getCurrentState();

      return NextResponse.json({
        success: true,
        persona: {
          slug: persona.slug,
          name: persona.name,
          profile: persona.profile,
        },
        emotionState: {
          primaryEmotion: emotionState.primary,
          intensity: emotionState.intensity,
          pleasure: emotionState.pleasure,
          arousal: emotionState.arousal,
        },
        conversationId: isolatedContext.conversationId,
      });
    } catch (error: unknown) {
      console.error('Switch persona error:', error);
      return NextResponse.json(
        { success: false, error: { code: '5001', message: '切换Persona失败' } },
        { status: 500 }
      );
    }
  }
);
