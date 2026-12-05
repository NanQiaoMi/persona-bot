import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectFormat, isSystemMessage, parseChatLog } from '@/lib/parsers';
import { POST as parseRoute } from '@/app/api/persona/parse/route';

const FIXTURES = path.join(process.cwd(), 'tests/fixtures/chatlogs');
const read = (name: string) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

function localIso(...args: [number, number, number, number, number, number?]) {
  return new Date(...args).toISOString();
}

describe('聊天记录格式识别与解析', () => {
  it.each([
    ['wechat-inline.txt', 'wechat-inline', 6],
    ['wechat-block.txt', 'wechat-block', 3],
    ['wechat-csv.csv', 'wechat-csv', 5],
    ['qq.txt', 'qq-txt', 2],
    ['imessage.txt', 'imessage-txt', 2],
    ['telegram.json', 'telegram-json', 2],
    ['generic.json', 'generic-json', 2],
    ['html.html', 'html', 2],
    ['loose.txt', 'loose-colon', 3],
  ])('%s 识别为 %s，解析出 %i 条消息', (file, format, count) => {
    const result = parseChatLog(read(file));
    expect(result.format).toBe(format);
    expect(result.messages).toHaveLength(count);
    expect(result.messages.every((message) => message.isFromTarget === false)).toBe(true);
  });

  it('微信逐条一行：时间、参与者统计、系统消息排除、时间范围', () => {
    const result = parseChatLog(read('wechat-inline.txt'));
    expect(result.dateRange.start).toBe(localIso(2024, 2, 1, 10, 0));
    expect(result.dateRange.end).toBe(localIso(2024, 2, 2, 9, 1));

    const az = result.participants.find((participant) => participant.name === '阿紫');
    expect(az).toMatchObject({ count: 3, textCount: 2 });
    expect(az?.samples).toContain('今天去看展吗？');
    expect(az?.firstAt).toBe(localIso(2024, 2, 1, 10, 0));

    const systemMessages = result.messages.filter((message) => message.isSystem);
    expect(systemMessages).toHaveLength(1);
    expect(systemMessages[0].content).toBe('撤回了一条消息');

    const xiaoMing = result.participants.find((participant) => participant.name === '小明');
    expect(xiaoMing).toMatchObject({ count: 2, textCount: 2 });
  });

  it('微信抬头一行 + 内容多行合并', () => {
    const result = parseChatLog(read('wechat-block.txt'));
    expect(result.messages.map((message) => message.content)).toEqual([
      '今天去看展吗？',
      '去呀，几点？\n可以带相机',
      '下午三点',
    ]);
    expect(result.messages[1].sender).toBe('小明');
    expect(result.messages[1].hasTimestamp).toBe(true);
  });

  it('CSV：单聊用 IsSender 区分双方，昵称列不当作发送人；Type 10000 是系统消息', () => {
    const result = parseChatLog(read('wechat-csv.csv'));
    expect(result.messages.map((message) => message.content)).toEqual([
      '今天去看展吗？',
      '去呀，几点？',
      '第一行\n第二行',
      '[图片]',
      '你已添加了阿紫，现在可以开始聊天了。',
    ]);
    // WeChatMsg 单聊 CSV 的 NickName 每行都是对方，IsSender=1 才是「我」
    expect(result.messages.map((message) => message.sender)).toEqual(['阿紫', '我', '阿紫', '阿紫', '我']);
    expect(result.messages.map((message) => message.type)).toEqual(['text', 'text', 'text', 'image', 'text']);

    const systemMessages = result.messages.filter((message) => message.isSystem);
    expect(systemMessages).toHaveLength(1);
    expect(systemMessages[0].content).toContain('你已添加了阿紫');

    expect(result.participants.find((participant) => participant.name === '阿紫')?.count).toBe(3);
    expect(result.participants.find((participant) => participant.name === '我')?.count).toBe(1);
  });

  it('QQ 导出：昵称后的 QQ 号 / 邮箱被去掉', () => {
    const result = parseChatLog(read('qq.txt'));
    expect(result.messages.map((message) => message.sender)).toEqual(['阿紫', '小明']);
    expect(result.messages.map((message) => message.content)).toEqual(['今天去看展吗？', '去呀，几点？']);
  });

  it('iMessage 导出：英文日期 + 发送人 + 内容', () => {
    const result = parseChatLog(read('imessage.txt'));
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0].timestamp).toEqual(new Date(2024, 2, 1, 10, 0, 0));
    expect(result.messages[1].content).toBe('去呀，几点？');
  });

  it('Telegram result.json：text 片段拼接，服务消息跳过', () => {
    const result = parseChatLog(read('telegram.json'));
    expect(result.messages.map((message) => message.content)).toEqual(['今天去看展吗？', '去呀，几点？']);
    expect(result.messages[1].sender).toBe('小明');
    expect(result.warnings.some((warning) => warning.includes('服务消息'))).toBe(true);
  });

  it('通用 JSON：秒/毫秒/ISO 时间都能认', () => {
    const result = parseChatLog(read('generic.json'));
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0].timestamp.getTime()).toBe(1709258400000);
    expect(result.messages[1].timestamp.toISOString()).toBe('2024-03-01T02:02:00.000Z');
  });

  it('HTML：去标签后按微信抬头解析', () => {
    const result = parseChatLog(read('html.html'));
    expect(result.messages.map((message) => message.sender)).toEqual(['阿紫', '小明']);
    expect(result.messages[0].content).toBe('今天去看展吗？');
  });

  it('纯文本兜底：没有时间时按导入顺序排列，不用当前时间伪造', () => {
    const result = parseChatLog(read('loose.txt'));
    expect(result.format).toBe('loose-colon');
    expect(result.messages).toHaveLength(3);
    expect(result.messages.every((message) => message.hasTimestamp === false)).toBe(true);
    expect(result.dateRange).toEqual({ start: null, end: null });
    expect(result.warnings).toContain('未找到时间，消息按导入顺序排列');
  });

  it('未知格式给出中文提示而不抛错', () => {
    const result = parseChatLog(read('unknown.txt'));
    expect(result.format).toBe('unknown');
    expect(result.messages).toEqual([]);
    expect(result.warnings[0]).toContain('未识别格式');
  });
});

describe('归一化与边界', () => {
  it('BOM、CRLF、全角冒号、零宽字符都被处理，内容里的时间原样保留', () => {
    const text =
      '\uFEFF2024-03-01 10:00 阿紫：你好\r\n' +
      '2024-03-01 10:01 小明: 在吗\r\n' +
      '2024-03-01 10:02 阿紫: 约 10:30 见\u200b';
    const result = parseChatLog(text);
    expect(result.format).toBe('wechat-inline');
    expect(result.messages).toHaveLength(3);
    expect(result.messages[0].sender).toBe('阿紫');
    expect(result.messages[2].content).toBe('约 10:30 见');
  });

  it('昵称里带空格也能正确切分', () => {
    const result = parseChatLog('2024-03-01 10:00:00 阿 紫\n你好');
    expect(result.messages[0].sender).toBe('阿 紫');
    expect(result.messages[0].content).toBe('你好');
  });

  it('内容里的冒号与时间字符串不被误判成新消息', () => {
    const result = parseChatLog('2024-03-01 10:00 阿紫: 约 10:30：老地方');
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('约 10:30：老地方');
  });

  it('URL 里的冒号不会被当成「昵称: 内容」', () => {
    const result = parseChatLog('说明文档\nhttps://example.com/path?a=1');
    expect(result.format).toBe('unknown');
  });

  it('强制指定格式时跳过识别', () => {
    const result = parseChatLog('2024-03-01 10:00:00 阿紫\n你好', { forceFormat: 'wechat-block' });
    expect(result.format).toBe('wechat-block');
    expect(result.messages).toHaveLength(1);
  });

  it('detectFormat 对空内容返回 unknown', () => {
    expect(detectFormat('   ').format).toBe('unknown');
  });
});

describe('性能', () => {
  // 全量测试时多个测试文件并行抢 CPU，墙钟会被其他 worker 拉长；这里以本进程实际消耗的
  // CPU 时间做主断言（串行实测约 0.4s），墙钟只做 10s 的异常兜底。
  it('10 万行记录 CPU 2 秒内解析完', { timeout: 20000 }, () => {
    const lines: string[] = [];
    for (let i = 0; i < 100000; i += 1) {
      lines.push(`2024-03-01 10:00 阿紫: 这是第${i}条消息，测试解析速度`);
    }
    const text = lines.join('\n');
    const cpuStarted = process.cpuUsage();
    const wallStarted = performance.now();
    const result = parseChatLog(text);
    const wallElapsed = performance.now() - wallStarted;
    const cpuUsed = process.cpuUsage(cpuStarted);
    const cpuElapsed = (cpuUsed.user + cpuUsed.system) / 1000;

    expect(result.messages).toHaveLength(100000);
    expect(cpuElapsed).toBeLessThan(2000);
    expect(wallElapsed).toBeLessThan(10000);
  });
});

describe('POST /api/persona/parse', () => {
  const callJson = (body: Record<string, unknown>) =>
    parseRoute(
      new Request('http://localhost/api/persona/parse', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    );

  it('JSON 入参：返回格式、参与者、时间范围与前 30 条预览', async () => {
    const response = await callJson({ text: read('wechat-inline.txt'), filename: 'wechat-inline.txt' });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.success).toBe(true);
    expect(data.format).toBe('wechat-inline');
    expect(data.confidence).toBeGreaterThan(0.3);
    expect(data.participants[0].name).toBe('阿紫');
    expect(data.preview).toHaveLength(6);
    expect(data.preview[0]).toMatchObject({ sender: '阿紫', content: '今天去看展吗？' });
    expect(data.totalCount).toBe(6);
    expect(data.dateRange.start).toBe(localIso(2024, 2, 1, 10, 0));
  });

  it('multipart 上传文件也能解析', async () => {
    const form = new FormData();
    form.set('file', new File([read('wechat-block.txt')], 'wechat-block.txt', { type: 'text/plain' }));
    const response = await parseRoute(
      new Request('http://localhost/api/persona/parse', { method: 'POST', body: form })
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.success).toBe(true);
    expect(data.format).toBe('wechat-block');
    expect(data.preview).toHaveLength(3);
  });

  it('空内容返回 400 和中文提示', async () => {
    const response = await callJson({ text: '   ' });
    expect(response.status).toBe(400);
    const data = await response.json();
    expect(data.error).toContain('空');
  });

  it('超过 20MB 返回 413', async () => {
    const response = await callJson({ text: 'a'.repeat(20 * 1024 * 1024 + 1) });
    expect(response.status).toBe(413);
  }, 30000);
});

describe('兜底', () => {
  it('弱命中的 CSV 没解析出消息时退回纯文本，不返回空结果', () => {
    const result = parseChatLog('阿紫：今天去看展吗？, 下午三点', { filename: 'notes.csv' });
    expect(result.format).toBe('loose-colon');
    expect(result.messages).toHaveLength(1);
    expect(result.warnings.some((warning) => warning.includes('纯文本兜底'))).toBe(true);
  });
});

describe('时间容错', () => {
  it('时间写错的消息保留，时间继承上一条而不是用当前时间', () => {
    const text = [
      '2024-03-01 10:00:00 阿紫',
      '你好',
      '2024-13-01 10:00:00 小明',
      '在吗',
    ].join('\n');
    const result = parseChatLog(text, { forceFormat: 'wechat-block' });
    expect(result.messages).toHaveLength(2);
    expect(result.messages[1].hasTimestamp).toBe(false);
    expect(result.messages[1].timestamp.getTime()).toBe(result.messages[0].timestamp.getTime());
  });
});

describe('审阅反馈回归', () => {
  it('系统消息：带名字前缀的撤回/拍一拍能识别，正常聊天不被误伤', () => {
    const cases: Array<[string, boolean]> = [
      ['阿紫撤回了一条消息', true],
      ['"小明" 拍了拍我', true],
      ['阿紫拍了拍我的肩膀', true],
      ['阿紫加入了群聊', true],
      ['你邀请小明加入了群聊', true],
      ['微信转账¥100.00', true],
      ['转账给你了，记得收', false],
      ['我们去加入了群聊吧', false],
      ['今天天气不错', false],
    ];
    for (const [text, expected] of cases) {
      expect(isSystemMessage(text), text).toBe(expected);
    }
  });

  it('CSV 的 Type 10000 即使文案不像系统消息也标系统', () => {
    const csv = [
      'IsSender,StrContent,StrTime,NickName,Type',
      '0,"随便一段提示",2024-03-01 10:00:00,阿紫,10000',
    ].join('\n');
    const result = parseChatLog(csv);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].isSystem).toBe(true);
  });

  it('抬头格式里，内容以「日期 时间」开头时仍属于上一条消息', () => {
    const text = [
      '2024-03-01 10:00:00 阿紫',
      '你好',
      '2024-01-02 09:00 老地方见',
    ].join('\n');
    const result = parseChatLog(text);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('你好\n2024-01-02 09:00 老地方见');
  });

  it('内容以带秒的日期开头、但时间早于上一条时，也不会被当成新消息', () => {
    const text = [
      '2024-03-01 10:00:00 阿紫',
      '你好',
      '2024-01-02 09:00:00 老地方见',
    ].join('\n');
    const result = parseChatLog(text, { forceFormat: 'wechat-block' });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('你好\n2024-01-02 09:00:00 老地方见');
  });

  it('抬头后紧跟下一个抬头、自己没内容时，并回上一条正文（时间更晚也一样）', () => {
    const text = [
      '2024-03-01 10:00:00 阿紫',
      '明天见面地点：',
      '2024-03-02 09:00:00 老地方见',
      '2024-03-01 10:05:00 小明',
      '好',
    ].join('\n');
    const result = parseChatLog(text, { forceFormat: 'wechat-block' });
    expect(result.messages.map((message) => message.sender)).toEqual(['阿紫', '小明']);
    expect(result.messages[0].content).toBe('明天见面地点：\n2024-03-02 09:00:00 老地方见');
    expect(result.participants.map((participant) => participant.name)).not.toContain('老地方见');
    expect(result.warnings.join('')).not.toContain('没有内容');
  });

  it('文末的空抬头（发送人没出现过）也并回上一条', () => {
    const text = ['2024-03-01 10:00:00 阿紫', '记一下', '2024-03-05 18:00:00 交房租'].join('\n');
    const result = parseChatLog(text, { forceFormat: 'wechat-block' });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('记一下\n2024-03-05 18:00:00 交房租');
  });

  it('熟面孔的空消息仍然跳过，不会拼进别人的话里', () => {
    const text = [
      '2024-03-01 10:00:00 阿紫',
      '在吗',
      '2024-03-01 10:01:00 小明',
      '在',
      '2024-03-01 10:02:00 阿紫',
      '2024-03-01 10:03:00 小明',
      '怎么了',
    ].join('\n');
    const result = parseChatLog(text, { forceFormat: 'wechat-block' });
    expect(result.messages.map((message) => message.content)).toEqual(['在吗', '在', '怎么了']);
    expect(result.warnings.join('')).toContain('1 条消息没有内容');
  });

  it('群聊 CSV：NickName 是群名时以 Sender 列为发言人，IsSender=1 仍是「我」', () => {
    const csv = [
      'IsSender,StrContent,StrTime,NickName,Sender,Type',
      '0,"周末爬山吗",2024-03-01 10:00:00,周末搭子群,阿紫,1',
      '0,"我去",2024-03-01 10:01:00,周末搭子群,老王,1',
      '1,"算我一个",2024-03-01 10:02:00,周末搭子群,,1',
      '0,"几点集合",2024-03-01 10:03:00,周末搭子群,阿紫,1',
    ].join('\n');
    const result = parseChatLog(csv);
    expect(result.messages.map((message) => message.sender)).toEqual(['阿紫', '老王', '我', '阿紫']);
    expect(result.participants.map((participant) => participant.name)).not.toContain('周末搭子群');
  });

  it('CSV 的 Sender 列某行为空时退回 NickName', () => {
    const csv = [
      'IsSender,StrContent,StrTime,NickName,Sender,Type',
      '0,"你好",2024-03-01 10:00:00,阿紫,,1',
      '1,"你好呀",2024-03-01 10:01:00,阿紫,,1',
    ].join('\n');
    const result = parseChatLog(csv);
    expect(result.messages.map((message) => message.sender)).toEqual(['阿紫', '我']);
  });

  it('中文 12 小时制时间（下午/晚上）能解析', () => {
    const inline = parseChatLog('2024-03-01 下午3:05 阿紫: 老地方见');
    expect(inline.format).toBe('wechat-inline');
    expect(inline.messages[0].timestamp).toEqual(new Date(2024, 2, 1, 15, 5));

    const block = parseChatLog('2024-03-01 晚上8:30 阿紫\n到了');
    expect(block.format).toBe('wechat-block');
    expect(block.messages[0].timestamp).toEqual(new Date(2024, 2, 1, 20, 30));
  });

  it('损坏的 JSON 直接报未知格式，不把 {"messages" 当发送人', () => {
    const result = parseChatLog('{"messages": [{"from": "阿紫", "text": "你好"');
    expect(result.format).toBe('unknown');
    expect(result.messages).toHaveLength(0);
    expect(result.warnings[0]).toContain('JSON');
  });

  it('合法但不是聊天记录的 JSON 也不退回纯文本', () => {
    const result = parseChatLog('{"foo": 1}', { filename: 'config.json' });
    expect(result.format).toBe('unknown');
    expect(result.messages).toHaveLength(0);
  });
});
