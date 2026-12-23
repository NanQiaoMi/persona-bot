export class BodyTooLargeError extends Error {
  readonly status = 413;
  readonly maxBytes: number;

  constructor(maxBytes: number, message?: string) {
    super(message || `请求体超过大小限制（最大 ${Math.round(maxBytes / (1024 * 1024))}MB）`);
    this.name = 'BodyTooLargeError';
    this.maxBytes = maxBytes;
  }
}

export class InvalidJsonBodyError extends Error {
  readonly status = 400;

  constructor(message = '请求体不是合法的 JSON 格式') {
    super(message);
    this.name = 'InvalidJsonBodyError';
  }
}

/**
 * Reads a Request body as raw bytes while enforcing a hard byte limit.
 * Checks Content-Length first and also counts streamed bytes to prevent bypasses.
 */
export async function readBytesWithLimit(request: Request, maxBytes: number): Promise<Uint8Array> {
  const contentLength = request.headers.get('content-length');
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new BodyTooLargeError(maxBytes);
    }
  }

  if (!request.body) {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new BodyTooLargeError(maxBytes);
    }
    return bytes;
  }

  const reader = request.body.getReader();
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
        throw new BodyTooLargeError(maxBytes);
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

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/** Same limit, decoded as UTF-8 text. */
export async function readTextWithLimit(request: Request, maxBytes: number): Promise<string> {
  return new TextDecoder('utf-8').decode(await readBytesWithLimit(request, maxBytes));
}

/**
 * Parses a Request JSON body with a hard byte limit.
 * Throws BodyTooLargeError (413) or InvalidJsonBodyError (400).
 */
export async function readJsonWithLimit<T = unknown>(
  request: Request,
  maxBytes: number
): Promise<T> {
  const text = await readTextWithLimit(request, maxBytes);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new InvalidJsonBodyError();
  }
}
