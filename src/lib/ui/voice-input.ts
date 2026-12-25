import { confirmDialog } from './feedback';

/** 语音输入用不了时告诉用户原因；用户自己取消的不提示，返回 null */
export function voiceInputProblem(code: string, secure: boolean): string | null {
  switch (code) {
    case 'aborted':
      return null;
    case 'unsupported':
      return secure ? '这个浏览器不支持语音输入，可以用键盘自带的听写' : HTTP_HINT;
    case 'not-allowed':
    case 'service-not-allowed':
      return secure ? '没有麦克风权限，请在浏览器里允许后再试' : HTTP_HINT;
    case 'audio-capture':
      return '没有找到麦克风';
    case 'no-speech':
      return '没听到声音，再试一次';
    case 'network':
      return '语音识别服务连不上，请稍后再试';
    default:
      return '语音输入没有成功，请再试一次';
  }
}

const HTTP_HINT = '通过局域网地址打开时，浏览器不开放麦克风，可以用键盘自带的听写';

const NOTICE_KEY = 'personabot-voice-input-notice';

/** 第一次用语音输入前说明录音可能去哪；看过一次就不再问 */
export async function confirmVoiceInput(): Promise<boolean> {
  try {
    if (window.localStorage.getItem(NOTICE_KEY)) return true;
  } catch {
    // 读不了就每次都说明
  }
  const ok = await confirmDialog({
    title: '开始语音输入？',
    description:
      '语音转文字由浏览器完成。部分浏览器（例如 Chrome）会把录音发给浏览器厂商识别。不想这样，可以用键盘自带的听写。',
    confirmText: '开始说话',
  });
  if (ok) {
    try {
      window.localStorage.setItem(NOTICE_KEY, '1');
    } catch {
      // 存不了就下次再说明
    }
  }
  return ok;
}
