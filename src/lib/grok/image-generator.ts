import fs from 'fs/promises';
import path from 'path';
import { ensureThumbnail } from '@/lib/media/thumbnails';
import {
  LOCAL_CHAT_MODELS,
  LOCAL_GATEWAY_BASE_URL,
  LOCAL_IMAGE_MODELS,
} from './models';

export { LOCAL_CHAT_MODELS, LOCAL_GATEWAY_BASE_URL, LOCAL_IMAGE_MODELS };

// 与存储层一致：PERSONABOT_DATA_ROOT 可把数据目录指到别处（测试时为临时目录）
export const GENERATED_MEDIA_DIR = path.join(
  /*turbopackIgnore: true*/ process.env.PERSONABOT_DATA_ROOT?.trim() || process.cwd(),
  '.data',
  'generated-media'
);

export { isLocalGatewayUrl } from '@/lib/llm/client';

/**
 * 为「贴纸表情包」与「情境照片」分别构造风格稳定的文生图 Prompt
 */
export function buildMediaGenerationPrompt(
  kind: 'photo' | 'sticker',
  caption: string,
  personaName: string,
  personaStyle?: string,
  appearanceAnchor?: string,
  sceneAnchor?: string
): string {
  const cleanCaption = caption.trim() || '日常开心瞬间';
  const styleHint = personaStyle ? ` (${personaStyle})` : '';
  const anchorLine = appearanceAnchor?.trim()
    ? `Consistent character appearance anchor: "${appearanceAnchor.trim()}".`
    : '';
  const sceneLine = sceneAnchor?.trim()
    ? `Consistent room/environment setting: "${sceneAnchor.trim()}".`
    : '';

  if (kind === 'sticker') {
    return [
      `Cute expressive messaging chat sticker illustration of an adorable stylized character representing "${personaName}"${styleHint}.`,
      anchorLine,
      `Expressive exaggerated facial emotion and body pose showing: "${cleanCaption}".`,
      'Clean solid off-white minimal background, thick clean outline, vibrant flat-matte vector sticker aesthetic, crisp centered composition, no watermark, no messy clutter.',
    ]
      .filter(Boolean)
      .join(' ');
  }

  return [
    `Natural candid lifestyle photograph matching this exact description: "${cleanCaption}".`,
    anchorLine,
    sceneLine,
    `Style tone matching "${personaName}"${styleHint}.`,
    'Realistic photography, natural lighting, authentic lens depth of field, high detail, aesthetic framing, no watermark, no text overlays.',
  ]
    .filter(Boolean)
    .join(' ');
}

export function buildReferenceAwarePrompt(
  kind: 'photo' | 'sticker',
  caption: string,
  personaName: string,
  personaStyle?: string,
  appearanceAnchor?: string,
  sceneAnchor?: string
): string {
  const cleanCaption = caption.trim() || '日常开心瞬间';
  const anchorLine = appearanceAnchor?.trim()
    ? `Maintain consistent traits: "${appearanceAnchor.trim()}".`
    : '';
  const sceneLine = sceneAnchor?.trim()
    ? `Consistent room/environment setting: "${sceneAnchor.trim()}".`
    : '';
  const styleHint = personaStyle ? ` (${personaStyle})` : '';

  if (kind === 'sticker') {
    return [
      `Create a cute messaging chat sticker preserving the exact character identity and facial features from the reference image (${personaName}${styleHint}).`,
      anchorLine,
      `Expression and pose: "${cleanCaption}". Clean minimal off-white background, vector sticker style.`,
    ]
      .filter(Boolean)
      .join(' ');
  }

  return [
    `Generate a natural candid photograph of the EXACT same person shown in the reference image (${personaName}${styleHint}), preserving her exact face, facial features, hairstyle, and identity.`,
    anchorLine,
    sceneLine,
    `New scene, pose, outfit and lighting: "${cleanCaption}".`,
    'Realistic smartphone candid photography, natural skin texture, authentic lighting, no watermark, no text overlays.',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * 构造标准人物一致性棚拍定妆照 Prompt（正面半身、纯浅灰无缝背景、均匀柔光、正视镜头无遮挡）
 */
export function buildStandardReferencePrompt(
  personaName: string,
  personaStyle?: string,
  appearanceAnchor?: string,
  hasSourceImage = false
): string {
  const styleHint = personaStyle ? ` (${personaStyle})` : '';
  const anchorLine = appearanceAnchor?.trim()
    ? `Character appearance traits: "${appearanceAnchor.trim()}".`
    : '';

  if (hasSourceImage) {
    return [
      `Create a clean standardized studio character reference portrait of the EXACT same person from the reference photo (${personaName}${styleHint}), preserving identical face, facial structure, eyes, nose, lips, hairstyle, hair color, skin tone, and identity.`,
      anchorLine,
      'Front-facing head-and-shoulders to chest-up studio portrait, looking directly at camera, neutral relaxed soft expression, clear unobstructed face.',
      'Clean solid light neutral gray seamless studio background, even soft diffused frontal studio lighting, no harsh shadows, no dramatic color cast, strip away cluttered background and occlusions.',
      'Sharp focus, realistic natural skin texture, high-resolution casting headshot quality, no sunglasses, no hands near face, no watermark, no text overlays.',
    ]
      .filter(Boolean)
      .join(' ');
  }

  return [
    `Create a clean standardized studio character reference portrait representing "${personaName}"${styleHint}.`,
    anchorLine,
    'Front-facing head-and-shoulders to chest-up studio portrait, looking directly at camera, neutral relaxed soft expression, clear unobstructed face.',
    'Clean solid light neutral gray seamless studio background, even soft diffused frontal studio lighting, no harsh shadows, realistic natural skin texture.',
    'Sharp focus, high-resolution casting headshot quality, no sunglasses, no hands near face, no watermark, no text overlays.',
  ]
    .filter(Boolean)
    .join(' ');
}

async function loadReferenceImageBuffer(
  referenceImageUrl?: string
): Promise<{ buffer: Buffer; filename: string; mimeType: string } | null> {
  if (!referenceImageUrl || !referenceImageUrl.trim()) return null;
  const trimmed = referenceImageUrl.trim();

  if (trimmed.startsWith('/api/media/')) {
    const rawName = trimmed.slice('/api/media/'.length).split('?')[0];
    if (!/^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/i.test(rawName)) {
      return null;
    }
    try {
      const fullPath = path.join(GENERATED_MEDIA_DIR, rawName);
      const buffer = await fs.readFile(fullPath);
      const ext = normalizeExt(rawName);
      const mimeType =
        ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
      return { buffer, filename: rawName, mimeType };
    } catch {
      return null;
    }
  }

  const dataMatch = trimmed.match(
    /^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i
  );
  if (dataMatch) {
    const mimeType = dataMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataMatch[1].toLowerCase();
    const ext = normalizeExt(mimeType);
    return {
      buffer: Buffer.from(dataMatch[2], 'base64'),
      filename: `reference.${ext}`,
      mimeType,
    };
  }

  return null;
}

function normalizeExt(mimeOrUrl: string): 'png' | 'jpg' | 'webp' {
  const lower = mimeOrUrl.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  return 'png';
}

export const MAX_REMOTE_IMAGE_BYTES = 15 * 1024 * 1024;

export async function readResponseBufferWithLimit(
  res: Response,
  maxBytes = MAX_REMOTE_IMAGE_BYTES
): Promise<Buffer> {
  const contentLength = res.headers.get('content-length');
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      if (res.body) {
        try {
          await res.body.cancel();
        } catch {
          // ignore cancel errors
        }
      }
      throw new Error(`远端图片超过大小限制（最大 ${Math.round(maxBytes / (1024 * 1024))}MB）`);
    }
  }

  if (!res.body) {
    const arrBuf = await res.arrayBuffer();
    if (arrBuf.byteLength > maxBytes) {
      throw new Error(`远端图片超过大小限制（最大 ${Math.round(maxBytes / (1024 * 1024))}MB）`);
    }
    return Buffer.from(arrBuf);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
        throw new Error(`远端图片超过大小限制（最大 ${Math.round(maxBytes / (1024 * 1024))}MB）`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore release errors
    }
  }

  return Buffer.concat(chunks, total);
}

/**
 * 清理指定媒体目录中过期且未被任何消息/角色引用的孤儿媒体文件。
 * 保留仍在 `referencedFilenames` 中、或尚未超过 `maxAgeMs` 的文件。
 */
export async function pruneOrphanMediaFiles(
  mediaDir: string,
  referencedFilenames: Iterable<string>,
  options?: { maxAgeMs?: number; nowMs?: number }
): Promise<{ deleted: string[]; kept: string[] }> {
  const maxAgeMs = options?.maxAgeMs ?? 24 * 60 * 60 * 1000;
  const nowMs = options?.nowMs ?? Date.now();
  const referenced = new Set<string>();
  for (const item of referencedFilenames) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const clean = item.split('?')[0].trim();
    const base = path.basename(clean);
    if (base) referenced.add(base);
  }

  let entries;
  try {
    entries = await fs.readdir(mediaDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { deleted: [], kept: [] };
    }
    throw err;
  }

  const deleted: string[] = [];
  const kept: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (referenced.has(name)) {
      kept.push(name);
      continue;
    }

    const fullPath = path.join(mediaDir, name);
    try {
      const stat = await fs.stat(fullPath);
      const ageMs = nowMs - stat.mtimeMs;
      if (ageMs < maxAgeMs) {
        kept.push(name);
        continue;
      }
      await fs.unlink(fullPath);
      deleted.push(name);
      // 若存在同名缩略图则一并清理（忽略不存在错误）
      const thumbPath = path.join(mediaDir, 'thumbs', `${path.parse(name).name}.webp`);
      await fs.unlink(thumbPath).catch(() => {});
    } catch {
      kept.push(name);
    }
  }

  return { deleted, kept };
}

export async function saveGeneratedMediaBuffer(
  buffer: Buffer,
  ext: 'png' | 'jpg' | 'webp' = 'png',
  prefix = 'media'
): Promise<string> {
  await fs.mkdir(GENERATED_MEDIA_DIR, { recursive: true });
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'media';
  const rand = Math.random().toString(36).slice(2, 8);
  const filename = `${safePrefix}_${Date.now()}_${rand}.${ext}`;
  const fullPath = path.join(GENERATED_MEDIA_DIR, filename);
  await fs.writeFile(fullPath, buffer);
  // 落盘时顺手生成缩略图，聊天卡片 / 相册第一次打开就是小图；失败不影响原图
  await ensureThumbnail(GENERATED_MEDIA_DIR, filename).catch(() => null);
  return `/api/media/${filename}`;
}

export interface GenerateMediaParams {
  kind: 'photo' | 'sticker';
  caption: string;
  personaName: string;
  personaStyle?: string;
  appearanceAnchor?: string;
  sceneAnchor?: string;
  referenceImageUrl?: string;
  baseUrl: string;
  apiKey?: string;
  imageModel: string;
  /** 输出尺寸，默认 1024x1024；朋友圈封面等横幅场景可传 1536x1024 */
  size?: string;
  /** 落盘文件名前缀，默认按 kind 区分 */
  filePrefix?: string;
}

export interface GenerateMediaResult {
  imageUrl?: string;
  model: string;
  prompt: string;
  usedReferenceImage?: boolean;
  errorHint?: string;
}

async function extractMediaResponse(
  res: Response,
  kind: 'photo' | 'sticker',
  model: string,
  prompt: string,
  usedReferenceImage = false,
  filePrefix?: string
): Promise<GenerateMediaResult | null> {
  const resolvedPrefix = filePrefix || (kind === 'sticker' ? 'sticker' : 'photo');
  const json = await res.json();
  const first = json?.data?.[0];

  if (first?.b64_json) {
    const buf = Buffer.from(String(first.b64_json), 'base64');
    const localUrl = await saveGeneratedMediaBuffer(
      buf,
      'png',
      resolvedPrefix
    );
    return { imageUrl: localUrl, model, prompt, usedReferenceImage };
  }

  if (first?.url) {
    const remoteUrl = String(first.url);
    if (remoteUrl.startsWith('data:image/')) {
      const match = remoteUrl.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
      if (match) {
        const ext = normalizeExt(match[1]);
        const buf = Buffer.from(match[2], 'base64');
        const localUrl = await saveGeneratedMediaBuffer(
          buf,
          ext,
          resolvedPrefix
        );
        return { imageUrl: localUrl, model, prompt, usedReferenceImage };
      }
    }

    try {
      const imgRes = await fetch(remoteUrl, {
        signal: AbortSignal.timeout(15000),
      });
      if (imgRes.ok) {
        const contentType = imgRes.headers.get('content-type') || 'image/png';
        const ext = normalizeExt(contentType);
        const buf = await readResponseBufferWithLimit(imgRes, MAX_REMOTE_IMAGE_BYTES);
        const localUrl = await saveGeneratedMediaBuffer(
          buf,
          ext,
          resolvedPrefix
        );
        return { imageUrl: localUrl, model, prompt, usedReferenceImage };
      }
    } catch {
      // Fallback to returning remoteUrl directly if binary download fails or exceeds limit
    }

    return { imageUrl: remoteUrl, model, prompt, usedReferenceImage };
  }

  return null;
}

function buildAuthHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (apiKey && apiKey !== 'your-api-key') {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function runImageEdit(params: {
  editsEndpoint: string;
  authHeaders: Record<string, string>;
  model: string;
  prompt: string;
  refImg: { buffer: Buffer; filename: string; mimeType: string };
  kind: 'photo' | 'sticker';
  filePrefix?: string;
  size?: string;
}): Promise<{ result?: GenerateMediaResult; status?: number; errText?: string }> {
  const form = new FormData();
  form.append('model', params.model);
  form.append('prompt', params.prompt);
  form.append('n', '1');
  form.append('size', params.size || '1024x1024');
  form.append(
    'image',
    new Blob([new Uint8Array(params.refImg.buffer)], {
      type: params.refImg.mimeType,
    }),
    params.refImg.filename
  );

  const editRes = await fetch(params.editsEndpoint, {
    method: 'POST',
    headers: params.authHeaders,
    body: form,
    signal: AbortSignal.timeout(120000),
  });

  if (!editRes.ok) {
    const errText = await editRes.text().catch(() => '');
    return { status: editRes.status, errText };
  }

  const extracted = await extractMediaResponse(
    editRes,
    params.kind,
    params.model,
    params.prompt,
    true,
    params.filePrefix
  );
  if (extracted?.imageUrl) {
    return { result: extracted };
  }
  return { status: editRes.status };
}

async function runTextToImage(params: {
  endpoint: string;
  authHeaders: Record<string, string>;
  model: string;
  prompt: string;
  kind: 'photo' | 'sticker';
  filePrefix?: string;
  size?: string;
}): Promise<GenerateMediaResult> {
  try {
    const res = await fetch(params.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...params.authHeaders,
      },
      body: JSON.stringify({
        model: params.model,
        prompt: params.prompt,
        n: 1,
        size: params.size || '1024x1024',
      }),
      signal: AbortSignal.timeout(120000),
    });

    if (res.status === 401 || res.status === 403) {
      return {
        model: params.model,
        prompt: params.prompt,
        errorHint: `本地网关未登录（HTTP ${res.status}），请先在客户端登录后填入密钥以生成真实图片`,
      };
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        model: params.model,
        prompt: params.prompt,
        errorHint: `生图接口返回异常（HTTP ${res.status}）${errText ? `: ${errText.slice(0, 60)}` : ''}`,
      };
    }

    const extracted = await extractMediaResponse(
      res,
      params.kind,
      params.model,
      params.prompt,
      false,
      params.filePrefix
    );
    if (extracted) {
      return extracted;
    }

    return {
      model: params.model,
      prompt: params.prompt,
      errorHint: '生图接口未返回有效图片数据，已保留文字描述卡片',
    };
  } catch {
    return {
      model: params.model,
      prompt: params.prompt,
      errorHint: '图片网关暂未连通，已展示文字情境卡片',
    };
  }
}

/**
 * 调用 OpenAI 兼容接口生成图片或表情包：若存在人物参考图，优先走 `/images/edits` 保持人物一致性，失败自动回退 `/images/generations`
 */
export async function generatePersonaMedia(
  params: GenerateMediaParams
): Promise<GenerateMediaResult> {
  const cleanBase = params.baseUrl.replace(/\/$/, '');
  const endpoint = `${cleanBase}/images/generations`;
  const editsEndpoint = `${cleanBase}/images/edits`;
  const model = params.imageModel || 'gpt-image-2.6';
  const prompt = buildMediaGenerationPrompt(
    params.kind,
    params.caption,
    params.personaName,
    params.personaStyle,
    params.appearanceAnchor,
    params.sceneAnchor
  );
  const authHeaders = buildAuthHeaders(params.apiKey);

  // Try reference-guided /images/edits first when a reference image is configured
  const refImg = await loadReferenceImageBuffer(params.referenceImageUrl);
  if (refImg) {
    try {
      const refPrompt = buildReferenceAwarePrompt(
        params.kind,
        params.caption,
        params.personaName,
        params.personaStyle,
        params.appearanceAnchor,
        params.sceneAnchor
      );
      const editAttempt = await runImageEdit({
        editsEndpoint,
        authHeaders,
        model,
        prompt: refPrompt,
        refImg,
        kind: params.kind,
        size: params.size,
        filePrefix: params.filePrefix,
      });
      if (editAttempt.result?.imageUrl) {
        return editAttempt.result;
      }
    } catch {
      // Fallback transparently to text-to-image /images/generations below
    }
  }

  return runTextToImage({
    endpoint,
    authHeaders,
    model,
    prompt,
    kind: params.kind,
    size: params.size,
    filePrefix: params.filePrefix,
  });
}

export interface GenerateStandardReferenceParams {
  personaName: string;
  personaStyle?: string;
  appearanceAnchor?: string;
  sourceImageUrl?: string;
  allowTextFallback?: boolean;
  baseUrl: string;
  apiKey?: string;
  imageModel: string;
}

/**
 * 基于首张照片或外貌锚点提炼/生成标准棚拍人物参考图（正面半身、纯浅灰背景、均匀柔光）
 */
export async function generateStandardReferencePortrait(
  params: GenerateStandardReferenceParams
): Promise<GenerateMediaResult> {
  const cleanBase = params.baseUrl.replace(/\/$/, '');
  const endpoint = `${cleanBase}/images/generations`;
  const editsEndpoint = `${cleanBase}/images/edits`;
  const model = params.imageModel || 'gpt-image-2.6';
  const authHeaders = buildAuthHeaders(params.apiKey);

  const sourceImg = await loadReferenceImageBuffer(params.sourceImageUrl);
  if (sourceImg) {
    const refPrompt = buildStandardReferencePrompt(
      params.personaName,
      params.personaStyle,
      params.appearanceAnchor,
      true
    );
    try {
      const editAttempt = await runImageEdit({
        editsEndpoint,
        authHeaders,
        model,
        prompt: refPrompt,
        refImg: sourceImg,
        kind: 'photo',
        filePrefix: 'ref',
      });
      if (editAttempt.result?.imageUrl) {
        return editAttempt.result;
      }
      if (params.allowTextFallback === false) {
        const statusHint = editAttempt.status
          ? `（HTTP ${editAttempt.status}）`
          : '';
        return {
          model,
          prompt: refPrompt,
          errorHint: `图生图提炼标准参考图失败${statusHint}，已保留原图作为兜底`,
        };
      }
    } catch {
      if (params.allowTextFallback === false) {
        return {
          model,
          prompt: refPrompt,
          errorHint: '图片网关暂未连通或不支持图生图提炼，已保留原图作为兜底',
        };
      }
    }
  }

  if (params.sourceImageUrl && params.allowTextFallback === false) {
    const prompt = buildStandardReferencePrompt(
      params.personaName,
      params.personaStyle,
      params.appearanceAnchor,
      true
    );
    return {
      model,
      prompt,
      errorHint: '未能读取源参考图文件，已保留原图作为兜底',
    };
  }

  const prompt = buildStandardReferencePrompt(
    params.personaName,
    params.personaStyle,
    params.appearanceAnchor,
    false
  );
  return runTextToImage({
    endpoint,
    authHeaders,
    model,
    prompt,
    kind: 'photo',
    filePrefix: 'ref',
  });
}
