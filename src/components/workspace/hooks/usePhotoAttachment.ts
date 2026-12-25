import { useRef, useState } from "react";
import { showToast } from "@/lib/ui/feedback";
import { PhotoError, uploadPhoto } from "@/lib/ui/photo";

export interface PhotoAttachment {
  /** 已经存好的地址；处理中为 null */
  url: string | null;
}

/** 输入框里待发的照片。跟着聊天走：切到别的聊天不带过去，免得发错人 */
export function usePhotoAttachment(channel: string | undefined) {
  const [photo, setPhoto] = useState<(PhotoAttachment & { channel?: string }) | null>(null);
  const latest = useRef(0);

  const attach = async (file: Blob) => {
    const turn = ++latest.current;
    setPhoto({ channel, url: null });
    try {
      const url = await uploadPhoto(file);
      if (turn === latest.current) setPhoto({ channel, url });
    } catch (err) {
      if (turn !== latest.current) return;
      setPhoto(null);
      if (!(err instanceof PhotoError)) console.error("Attach photo failed:", err);
      showToast(err instanceof PhotoError ? err.message : "照片没处理好，请再试一次", "error");
    }
  };
  const clear = () => {
    latest.current += 1;
    setPhoto(null);
  };
  return { photo: photo && photo.channel === channel ? photo : null, attach, clear };
}
