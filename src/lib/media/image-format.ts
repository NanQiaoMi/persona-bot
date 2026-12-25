/** 图片的真实格式与 WebP 转换。压缩过的旧图仍叫原来的 .png，所以格式一律看文件头，不看扩展名 */
import { loadSharp } from './thumbnails';

export type ImageExt = 'png' | 'jpg' | 'webp';

export function imageExtOf(data: Buffer): ImageExt | null {
  if (data.length < 12) return null;
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** 认不出时按文件名猜 */
export function imageMimeOf(data: Buffer, filename: string): string {
  const ext = imageExtOf(data) ?? /\.(jpe?g|webp)$/i.exec(filename)?.[1].toLowerCase().replace('jpeg', 'jpg');
  return ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
}

/** 核对时缩到这么大逐点比较，平均相差超过这个数（满分 255）就当作转坏了 */
const CHECK_SIZE = 32;
const MAX_AVERAGE_DIFF = 6;

/**
 * PNG 转成 WebP，并重新解码核对尺寸与画面。
 * 不是 PNG、转换失败、核对不上，或省不到一成时返回 null，调用方应保留原图。
 */
export async function pngToWebp(data: Buffer): Promise<Buffer | null> {
  if (imageExtOf(data) !== 'png') return null;
  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    // 靠附加信息标方向的图，转换后会躺倒
    if (((await sharp(data).metadata()).orientation ?? 1) > 1) return null;
    const out = await sharp(data).webp({ quality: 90, smartSubsample: true }).toBuffer();
    if (out.length > data.length * 0.9) return null;
    const look = async (image: Buffer) => {
      const { width, height } = await sharp(image).metadata();
      // 完整解码一遍，坏掉的数据会在这里报错
      const pixels = await sharp(image).toColourspace('srgb').ensureAlpha().resize(CHECK_SIZE, CHECK_SIZE, { fit: 'fill' }).raw().toBuffer();
      return { width, height, pixels };
    };
    const [before, after] = [await look(data), await look(out)];
    if (before.width !== after.width || before.height !== after.height || before.pixels.length !== after.pixels.length) return null;
    let diff = 0;
    for (let i = 0; i < before.pixels.length; i += 1) diff += Math.abs(before.pixels[i] - after.pixels[i]);
    return diff / before.pixels.length <= MAX_AVERAGE_DIFF ? out : null;
  } catch {
    return null;
  }
}

/** 发给生图服务前把 WebP 换回 PNG：不是每家服务都收 WebP。换不了就原样发 */
export async function webpToPng(data: Buffer): Promise<Buffer> {
  if (imageExtOf(data) !== 'webp') return data;
  const sharp = await loadSharp();
  return sharp ? sharp(data).png().toBuffer().catch(() => data) : data;
}
