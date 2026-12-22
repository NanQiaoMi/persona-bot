/**
 * 聊天记录文本归一化与系统消息识别。
 * 只做「不改变语义」的清洗：去 BOM / 零宽字符、统一换行、不换行空格转普通空格。
 * 全角冒号不在这里整体替换——那会改到消息正文，具体格式解析器按需同时接受 `:` 和 `：`。
 */

const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff]/g;

export function normalizeChatText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(ZERO_WIDTH, '')
    .replace(/\u00a0/g, ' ');
}

/**
 * 纯 TS 解码上传的聊天记录字节流：
 * 优先按严格 UTF-8 (`fatal: true`) 解码；若 UTF-8 校验失败（常见于 Windows 微信/QQ 导出的 GBK/GB18030 文件），
 * 回退到 Node/Web 标准内置的 `gb18030` 解码器，严禁引入外部子进程。
 */
export function decodeChatLogBytes(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

/** 取前 n 行做格式嗅探，避免大文件重复扫描 */
export function firstLines(text: string, n = 200): string {
  if (!text) return '';
  let index = 0;
  let lines = 0;
  while (lines < n) {
    const next = text.indexOf('\n', index);
    if (next === -1) return text;
    index = next + 1;
    lines += 1;
  }
  return text.slice(0, index);
}

const SYSTEM_PATTERNS: RegExp[] = [
  /^以下是(新消息|更早的消息)/,
  // 「阿紫撤回了一条消息」「你撤回了一条消息」；正常句子里带别的字不匹配
  /^.{0,20}撤回了一条消息[。.]?$/,
  // 「"小明" 拍了拍我」；以及「阿紫拍了拍我的肩膀」
  /^["“][^"”\n]{1,20}["”]\s*拍了拍/,
  /^[^\s，。！？\n]{1,16}\s*拍了拍(我|你|他|她)?(的)?[^，。！？\n]{0,12}$/,
  // 「阿紫加入了群聊」「你邀请小明加入了群聊」；「我们去加入了群聊吧」不算
  /^.{0,24}加入了群聊[。.]?$/,
  /^.{0,24}移出了群聊[。.]?$/,
  /^修改群名为/,
  /^\[系统\]/i,
  /^<sysmsg/i,
  /^领取了.{0,12}红包/,
  /^红包.{0,12}(被领取|已过期|退款)/,
  // 转账提示是系统消息；「转账给你了，记得收」是正常聊天
  /^\[转账\]/,
  /^(微信|支付宝)?转账\s*[¥￥]?\s*\d+(\.\d+)?$/,
  /^(微信|支付宝)?转账$/,
  /^你已添加了.{0,40}现在可以开始聊天[。.]?$/,
  /^开启了朋友验证/,
  /^消息已发出，但被对方拒收/,
  /^你还不是他（她）朋友/,
  /^对方开启了朋友验证/,
  /^该消息类型暂不支持展示/,
];

/** 先做一次便宜的预筛，避免每条普通消息都跑十几个正则 */
const SYSTEM_HINT =
  /撤回|拍了拍|加入|群聊|系统|红包|转账|验证|拒收|公告|新消息|更早的消息|修改群名|领取|过期|退款|添加|聊天/;

/** 系统消息/噪声：统计与蒸馏都要排除，但保留在 messages 里并标记 isSystem */
export function isSystemMessage(content: string): boolean {
  const text = content.trim();
  if (!text) return false;
  if (!SYSTEM_HINT.test(text)) return false;
  return SYSTEM_PATTERNS.some((pattern) => pattern.test(text));
}
