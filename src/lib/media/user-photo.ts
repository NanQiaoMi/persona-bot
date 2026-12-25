/**
 * 你发的照片：单独存成 .data/generated-media/user_<内容摘要>.<格式>，聊天记录里只留地址。
 *
 * 文件名由内容决定，同一张图只存一份；旧聊天转存到一半中断后重来，也不会多出重复的文件。
 * 和生成的图不同，这些照片没法重新生成，所以备份总会带上它们（见 isUserPhotoFile 的用处）。
 */
import crypto from 'crypto';
import { fs, path } from '@/lib/node-io';
import { GENERATED_MEDIA_DIR } from './media-dir';

const USER_PHOTO_RE = /^user_[0-9a-f]{32}\.(png|jpg|webp)$/;
const PHOTO_URL_PREFIX = '/api/media/';
const EMBEDDED_RE = /^data:image\/[a-z0-9.+-]+;base64,/i;
/** 用来快速判断一段原始文本里有没有整张嵌入的图 */
export const EMBEDDED_IMAGE_MARK = 'data:image/';

export const isUserPhotoFile = (name: string) => USER_PHOTO_RE.test(name);

/** 按文件头认格式，不信扩展名和声明的类型 */
function photoExt(data: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (data.length < 12) return null;
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** 存一张照片，返回地址；不是 PNG / JPG / WebP 时返回 null。返回时文件已经真正写进磁盘 */
export async function saveUserPhoto(data: Buffer): Promise<string | null> {
  const ext = photoExt(data);
  if (!ext) return null;
  const name = `user_${crypto.createHash('sha256').update(data).digest('hex').slice(0, 32)}.${ext}`;
  const target = path.join(GENERATED_MEDIA_DIR, name);
  const existing = await fs.readFile(target).catch(() => null);
  if (existing?.equals(data)) {
    // 又用上了：别因为是很久以前的文件，还没写进聊天就被当成没用的
    const now = new Date();
    await fs.utimes(target, now, now).catch(() => {});
    return PHOTO_URL_PREFIX + name;
  }
  await fs.mkdir(GENERATED_MEDIA_DIR, { recursive: true });
  const tmp = path.join(GENERATED_MEDIA_DIR, `.${name}.${crypto.randomUUID()}.tmp`);
  try {
    const file = await fs.open(tmp, 'wx');
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return PHOTO_URL_PREFIX + name;
}

/**
 * 把消息里整张嵌入的图转存成文件，换成地址。没有可换的就原样返回同一个数组。
 * 存不了的（格式不支持、磁盘满）保持原样，不会丢图。
 */
export async function externalizePhotos<T extends { imageUrl?: string }>(messages: T[]): Promise<T[]> {
  let out = messages;
  for (let i = 0; i < messages.length; i += 1) {
    const url = messages[i]?.imageUrl;
    const head = typeof url === 'string' && EMBEDDED_RE.exec(url);
    if (!head) continue;
    const saved = await saveUserPhoto(Buffer.from(url!.slice(head[0].length), 'base64')).catch((err) => {
      console.error('[storage] 照片转存失败，暂时保持原样：', err);
      return null;
    });
    if (!saved) continue;
    if (out === messages) out = [...messages];
    out[i] = { ...messages[i], imageUrl: saved };
  }
  return out;
}

/** 导出到别的电脑时把照片装回消息里；不是你发的照片、或文件已不在时返回 null */
export async function embedUserPhoto(url: string | undefined): Promise<string | null> {
  const name = url?.startsWith(PHOTO_URL_PREFIX) ? url.slice(PHOTO_URL_PREFIX.length) : '';
  if (!isUserPhotoFile(name)) return null;
  const data = await fs.readFile(path.join(GENERATED_MEDIA_DIR, name)).catch(() => null);
  const type = name.endsWith('.jpg') ? 'jpeg' : name.slice(name.lastIndexOf('.') + 1);
  return data && `data:image/${type};base64,${data.toString('base64')}`;
}
