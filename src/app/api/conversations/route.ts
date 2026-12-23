import { NextResponse } from 'next/server';
import {
  BodyTooLargeError,
  InvalidJsonBodyError,
  readJsonWithLimit,
} from '@/lib/http/body-limit';
import {
  EmotionVersionConflictError,
  storageRepo,
} from '@/lib/storage/repository';
import type { ConversationMessage, PersonaEmotionSnapshot } from '@/lib/storage/types';

export const dynamic = 'force-dynamic';

const MAX_CONVERSATION_BODY_BYTES = 10 * 1024 * 1024; // 10MB

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidEmotionPatch(value: unknown): value is Partial<PersonaEmotionSnapshot> {
  if (!isPlainObject(value)) return false;
  const numericFields = ['pleasure', 'arousal', 'dominance', 'intensity', 'decayRate'] as const;
  for (const key of numericFields) {
    if (value[key] !== undefined && (typeof value[key] !== 'number' || !Number.isFinite(value[key]))) {
      return false;
    }
  }
  return true;
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const slug = searchParams.get('slug');
    const limit = parseInt(searchParams.get('limit') || '100', 10);

    if (!slug) {
      return NextResponse.json(
        { success: false, error: { code: '2001', message: '缺少slug参数' } },
        { status: 400 }
      );
    }

    const persona = await storageRepo.getPersona(slug);
    if (!persona) {
      return NextResponse.json(
        { success: false, error: { code: '3001', message: 'Persona不存在' } },
        { status: 404 }
      );
    }

    const messages = await storageRepo.getConversation(slug, limit);
    return NextResponse.json({
      success: true,
      messages,
      emotionState: persona.emotionState,
      emotionVersion: persona.emotionVersion ?? persona.emotionState.version ?? 0,
      intimacy: persona.intimacy,
    });
  } catch (error) {
    console.error('Get conversation error:', error);
    return NextResponse.json(
      { success: false, error: { code: '5001', message: '获取聊天记录失败' } },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJsonWithLimit<unknown>(request, MAX_CONVERSATION_BODY_BYTES);
    if (!isPlainObject(body)) {
      return NextResponse.json(
        { success: false, error: { code: '2001', message: '请求体必须是 JSON 对象' } },
        { status: 400 }
      );
    }

    const { slug, messages, emotionState, intimacy, expectedVersion } = body;

    if (typeof slug !== 'string' || !slug.trim() || !Array.isArray(messages)) {
      return NextResponse.json(
        { success: false, error: { code: '2001', message: '缺少必要参数' } },
        { status: 400 }
      );
    }

    if (emotionState !== undefined && !isValidEmotionPatch(emotionState)) {
      return NextResponse.json(
        { success: false, error: { code: '2002', message: 'emotionState 字段格式非法' } },
        { status: 400 }
      );
    }

    if (
      intimacy !== undefined &&
      (typeof intimacy !== 'number' || !Number.isFinite(intimacy) || intimacy < 0 || intimacy > 100)
    ) {
      return NextResponse.json(
        { success: false, error: { code: '2002', message: 'intimacy 必须是 0~100 之间的合法数字' } },
        { status: 400 }
      );
    }

    if (
      expectedVersion !== undefined &&
      (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 0)
    ) {
      return NextResponse.json(
        { success: false, error: { code: '2002', message: 'expectedVersion 必须是非负整数' } },
        { status: 400 }
      );
    }

    const persona = await storageRepo.getPersona(slug);
    if (!persona) {
      return NextResponse.json(
        { success: false, error: { code: '3001', message: 'Persona不存在' } },
        { status: 404 }
      );
    }

    // 「新对话」：原来的记录移进回收区，7 天内可以恢复
    let clearedId: string | null = null;
    if (messages.length === 0) clearedId = await storageRepo.clearConversation(slug);
    else await storageRepo.saveConversation(slug, messages as ConversationMessage[]);

    // 避免普通会话消息保存请求无条件覆盖服务端最新情绪状态：
    // 1) 若携带 expectedVersion，走严格乐观锁校验（冲突返回 409）；
    // 2) 未携带 expectedVersion 时，仅当客户端显式传入的 emotionState.lastUpdated 严格晚于服务端最新状态时才更新，
    //    否则保留服务端最新情绪状态，防止旧客户端快照回写覆盖并发回合的情绪演化。
    if (emotionState !== undefined || typeof intimacy === 'number') {
      const hasExpectedVersion = typeof expectedVersion === 'number';
      const serverUpdatedMs = Date.parse(persona.emotionState.lastUpdated || '');
      const clientUpdatedMs =
        emotionState && typeof emotionState.lastUpdated === 'string'
          ? Date.parse(emotionState.lastUpdated)
          : NaN;
      const clientIsStrictlyNewer =
        Number.isFinite(clientUpdatedMs) &&
        (!Number.isFinite(serverUpdatedMs) || clientUpdatedMs > serverUpdatedMs);

      if (hasExpectedVersion || clientIsStrictlyNewer) {
        await storageRepo.updateEmotionAndIntimacy(
          slug,
          emotionState
            ? {
                ...persona.emotionState,
                ...emotionState,
                lastUpdated:
                  typeof emotionState.lastUpdated === 'string'
                    ? emotionState.lastUpdated
                    : new Date().toISOString(),
              }
            : persona.emotionState,
          typeof intimacy === 'number' ? intimacy : persona.intimacy,
          undefined,
          {
            expectedVersion: hasExpectedVersion ? expectedVersion : undefined,
            preserveSulkingIfOmitted: true,
          }
        );
      }
    }

    return NextResponse.json({
      success: true,
      savedCount: messages.length,
      ...(clearedId ? { clearedId } : {}),
    });
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json(
        { success: false, error: { code: '2013', message: error.message } },
        { status: 413 }
      );
    }
    if (error instanceof InvalidJsonBodyError) {
      return NextResponse.json(
        { success: false, error: { code: '2001', message: error.message } },
        { status: 400 }
      );
    }
    if (error instanceof EmotionVersionConflictError) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: error.code,
            message: error.message,
            currentVersion: error.currentVersion,
          },
        },
        { status: 409 }
      );
    }
    console.error('Save conversation error:', error);
    return NextResponse.json(
      { success: false, error: { code: '5001', message: '保存聊天记录失败' } },
      { status: 500 }
    );
  }
}
