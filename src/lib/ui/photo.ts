/** 发照片前在浏览器里缩小并重新编码（顺带去掉拍摄地点等信息），再传给本机服务存成文件 */

const LONG_SIDE = 1600;
/** 长截图按长边缩会糊到看不清字，所以短边至少留这么宽 */
const MIN_SHORT_SIDE = 720;
const MAX_LONG_SIDE = 8000;

/** 可以直接显示给用户的错误 */
export class PhotoError extends Error {}

export function fitPhoto(width: number, height: number): { width: number; height: number } {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  const scale = Math.min(1, Math.max(LONG_SIDE / long, MIN_SHORT_SIDE / short), MAX_LONG_SIDE / long);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function shrink(file: Blob): Promise<Blob> {
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode().catch(() => {
      throw new PhotoError("这张图片打不开，可能是不支持的格式，换成 JPG 或 PNG 再试");
    });
    const { width, height } = fitPhoto(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      // JPG 没有透明：透明处垫白，不然会变黑
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
    }
    const blob = ctx && (await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.86)));
    if (!blob) throw new PhotoError("这张图片没能处理好，换一张再试");
    return blob;
  } finally {
    URL.revokeObjectURL(src);
  }
}

export async function uploadPhoto(file: Blob): Promise<string> {
  const body = await shrink(file);
  const res = await fetch("/api/media/photo", { method: "POST", headers: { "Content-Type": body.type }, body }).catch(() => {
    throw new PhotoError("连不上本机服务，照片没存上");
  });
  const data = await res.json().catch(() => null);
  if (!data?.success) throw new PhotoError(data?.error || "照片没存上，请再试一次");
  return data.imageUrl as string;
}
