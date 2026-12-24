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
