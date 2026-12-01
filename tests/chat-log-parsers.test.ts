import { describe, it, expect } from 'vitest';
import { WeChatParser } from '@/lib/parsers/wechat';
import { ParserFactory } from '@/lib/parsers/factory';
import type { ChatParser, ParseResult } from '@/lib/parsers/types';

const parser = new WeChatParser();

const SAMPLE = [
  '2026-05-01 21:10 小美: 你好',
  '2026/05/01 21:11:30 我：在吗',
  '第二行',
  '',
  '2026-05-02 08:00 小美: [图片]',
  '2026-05-02 08:01 小美: [语音]',
  '2026-05-03 09:00 我: 好的',
].join('\n');

describe('WeChatParser.parse', () => {
  it('解析两种日期分隔符、可选秒数与全半角冒号', () => {
    const { messages } = parser.parse(SAMPLE, '小美');
    expect(messages).toHaveLength(5);

    expect(messages[0]).toMatchObject({ id: 'msg_0', sender: '小美', content: '你好', type: 'text', isFromTarget: true });
    // 解析器把无时区字符串交给 new Date()，按本地时间比较，避免 CI 时区差异
    expect(messages[0].timestamp.getTime()).toBe(new Date(2026, 4, 1, 21, 10).getTime());

    expect(messages[1]).toMatchObject({ id: 'msg_1', sender: '我', isFromTarget: false });
    expect(messages[1].timestamp.getTime()).toBe(new Date(2026, 4, 1, 21, 11, 30).getTime());
  });

  it('无时间戳的续行用换行拼到上一条，空行忽略，首条之前的行丢弃', () => {
    const { messages } = parser.parse(`导出说明\n${SAMPLE}`, '小美');
    expect(messages).toHaveLength(5);
    expect(messages[1].content).toBe('在吗\n第二行');
  });

  it.each([
    ['[图片]', 'image'],
    ['<image src="a.jpg"/>', 'image'],
    ['[语音]', 'voice'],
    ['[视频]', 'video'],
    ['[文件]', 'file'],
    ['[位置]', 'location'],
    ['[表情]', 'sticker'],
    ['普通文字', 'text'],
  ])('识别消息类型 %s → %s', (content, type) => {
    const { messages } = parser.parse(`2026-05-01 21:10 小美: ${content}`, '小美');
    expect(messages[0].type).toBe(type);
  });

  it('发送者在第一个冒号处切分，内容里的冒号原样保留', () => {
    const { messages } = parser.parse('2026-05-01 21:10 小美: 约 10:30：老地方', '小美');
    expect(messages[0].sender).toBe('小美');
    expect(messages[0].content).toBe('约 10:30：老地方');
  });

  it('统计：总数、目标人数、参与者去重保序、时间范围、只按文本算平均长度', () => {
    const { metadata, statistics } = parser.parse(SAMPLE, '小美');
    expect(metadata.totalCount).toBe(5);
    expect(metadata.targetCount).toBe(3);
    expect(metadata.participants).toEqual(['小美', '我']);
    expect(metadata.dateRange.start.getTime()).toBe(new Date(2026, 4, 1, 21, 10).getTime());
    expect(metadata.dateRange.end.getTime()).toBe(new Date(2026, 4, 3, 9, 0).getTime());

    expect(statistics).toMatchObject({ textCount: 3, imageCount: 1, voiceCount: 1 });
    // 文本：'你好'(2) + '在吗\n第二行'(6) + '好的'(2) = 10 / 3
    expect(statistics.averageLength).toBeCloseTo(10 / 3);
  });

  it('没有文本消息时平均长度为 0', () => {
    const { statistics } = parser.parse('2026-05-01 21:10 小美: [图片]', '小美');
    expect(statistics.averageLength).toBe(0);
  });

  // 疑似问题：dateRange 直接取首尾消息时间，记录乱序时 start 会晚于 end；应取最小/最大值
  it('记录乱序时 dateRange 按首尾取值（现状）', () => {
    const { metadata } = parser.parse('2026-05-03 09:00 我: 后\n2026-05-01 09:00 我: 前', '小美');
    expect(metadata.dateRange.start.getTime()).toBeGreaterThan(metadata.dateRange.end.getTime());
  });
});

describe('WeChatParser.validate', () => {
  it.each([
    ['', ['内容为空', '未找到有效的日期时间格式']],
    ['   ', ['内容为空', '未找到有效的日期时间格式']],
    ['没有时间的内容', ['未找到有效的日期时间格式']],
  ])('非法内容 %j 返回对应错误', (content, errors) => {
    expect(parser.validate(content)).toEqual({ valid: false, errors });
  });

  it('合法内容通过', () => {
    expect(parser.validate(SAMPLE)).toEqual({ valid: true, errors: [] });
  });
});

describe('ParserFactory', () => {
  it('未知类型抛错', () => {
    const factory = new ParserFactory();
    expect(() => factory.parse({ type: 'telegram', targetName: 'x' }, SAMPLE)).toThrow('不支持的解析类型: telegram');
  });

  it('内容校验失败抛错', () => {
    const factory = new ParserFactory();
    expect(() => factory.parse({ type: 'wechat', targetName: 'x' }, '')).toThrow(/^内容验证失败: 内容为空/);
  });

  it('按日期过滤后重算 totalCount 与 targetCount（含边界）', () => {
    const factory = new ParserFactory();
    const result = factory.parse(
      {
        type: 'wechat',
        targetName: '小美',
        startDate: new Date(2026, 4, 2, 8, 0),
        endDate: new Date(2026, 4, 2, 23, 59),
      },
      SAMPLE
    );
    expect(result.messages.map((m) => m.content)).toEqual(['[图片]', '[语音]']);
    expect(result.metadata.totalCount).toBe(2);
    expect(result.metadata.targetCount).toBe(2);
  });

  // 疑似问题：过滤后 statistics / participants / dateRange 没有重算，仍是过滤前的值
  it('过滤后 statistics 与 participants 仍是过滤前的值（现状）', () => {
    const factory = new ParserFactory();
    const result = factory.parse(
      { type: 'wechat', targetName: '小美', startDate: new Date(2026, 4, 3) },
      SAMPLE
    );
    expect(result.messages).toHaveLength(1);
    expect(result.statistics.textCount).toBe(3);
    expect(result.metadata.participants).toEqual(['小美', '我']);
  });

  it('autoDetect 识别微信格式，无法识别返回 null', () => {
    const factory = new ParserFactory();
    expect(factory.autoDetect(SAMPLE)).toBe('wechat');
    expect(factory.autoDetect('hello world')).toBeNull();
  });

  it('registerParser 注册的自定义解析器会被 parse 使用', () => {
    const factory = new ParserFactory();
    const fake: ParseResult = {
      messages: [],
      metadata: { totalCount: 0, targetCount: 0, dateRange: { start: new Date(0), end: new Date(0) }, participants: [] },
      statistics: { textCount: 0, imageCount: 0, voiceCount: 0, averageLength: 0 },
    };
    const custom: ChatParser = {
      type: 'imessage',
      validate: () => ({ valid: true, errors: [] }),
      parse: () => fake,
    };
    factory.registerParser('imessage', custom);
    expect(factory.parse({ type: 'imessage', targetName: 'x' }, 'anything')).toBe(fake);
  });
});
