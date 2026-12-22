import { NextResponse } from 'next/server';
import { BodyTooLargeError, InvalidJsonBodyError, readJsonWithLimit } from '@/lib/http/body-limit';
import { distillPersona } from '@/lib/persona/distiller';
import type { PersonaMode } from '@/lib/storage/types';

const MAX_BODY_BYTES = 20 * 1024 * 1024;

function validateOptionalString(
  raw: Record<string, unknown>,
  field: string
): { ok: true; value?: string } | { ok: false; error: string } {
  const val = raw[field];
  if (val === undefined || val === null) return { ok: true, value: undefined };
  if (typeof val !== 'string') {
    return { ok: false, error: `Field "${field}" must be a string` };
  }
  return { ok: true, value: val };
}

export async function POST(request: Request) {
  try {
    let rawBody: unknown;
    try {
      rawBody = await readJsonWithLimit(request, MAX_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        return NextResponse.json({ error: err.message }, { status: 413 });
      }
      if (err instanceof InvalidJsonBodyError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }

    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
    }
    const body = rawBody as Record<string, unknown>;

    if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 });
    }

    const stringFields = [
      'basicInfo',
      'personalityInfo',
      'chatLogText',
      'targetSpeaker',
      'selfName',
      'defaultMode',
      'avatarEmoji',
      'basicPersonality',
      'appearanceAnchor',
    ] as const;

    const validated: Record<string, string | undefined> = {};
    for (const field of stringFields) {
      const check = validateOptionalString(body, field);
      if (!check.ok) {
        return NextResponse.json({ error: check.error }, { status: 400 });
      }
      validated[field] = check.value;
    }

    let chatLogFilenames: string[] | undefined;
    if (body.chatLogFilenames !== undefined && body.chatLogFilenames !== null) {
      if (
        !Array.isArray(body.chatLogFilenames) ||
        !body.chatLogFilenames.every((item) => typeof item === 'string')
      ) {
        return NextResponse.json(
          { error: 'Field "chatLogFilenames" must be an array of strings' },
          { status: 400 }
        );
      }
      chatLogFilenames = body.chatLogFilenames;
    }

    const result = await distillPersona(
      {
        name: body.name,
        basicInfo: validated.basicInfo,
        personalityInfo: validated.personalityInfo,
        chatLogText: validated.chatLogText,
        targetSpeaker: validated.targetSpeaker,
        selfName: validated.selfName,
        chatLogFilenames,
        defaultMode: validated.defaultMode as PersonaMode | undefined,
        avatarEmoji: validated.avatarEmoji,
        ensureUniqueSlug: body.ensureUniqueSlug !== false,
        basicPersonality: validated.basicPersonality,
        appearanceAnchor: validated.appearanceAnchor,
      },
      { signal: request.signal }
    );

    return NextResponse.json({
      success: true,
      slug: result.persona.slug,
      persona: result.persona,
      isLiveLLM: result.isLiveLLM,
      chatStats: result.chatStats,
      stages: result.stages,
      stageLog: result.stageLog,
      warnings: result.warnings,
      summary: {
        name: result.persona.name,
        mbti: result.persona.profile.mbti || '',
        attachment: result.persona.profile.attachment || '',
        tags: result.persona.profile.personalityTags,
      },
    });
  } catch (error) {
    if (request.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      return NextResponse.json({ error: '请求已取消' }, { status: 499 });
    }
    console.error('[Pipeline v3] Error:', error);
    const message = error instanceof Error ? error.message : 'Pipeline failed';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
