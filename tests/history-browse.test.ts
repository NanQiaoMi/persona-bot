import { describe, expect, it } from 'vitest';
import {
  historyToMarkdown,
  locateMessage,
  pageAfter,
  pageAround,
  pageBefore,
  searchHistory,
} from '@/lib/chat/history-query';
import { slideOlder, withOlder, type OlderMessages } from '@/lib/chat/history-window';
import type { ConversationMessage } from '@/lib/storage/types';

const START = Date.parse('2026-12-01T00:00:00.000Z');
function msg(i: number, patch: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id: `m${i}`,
    role: i % 2 ? 'assistant' : 'user',
    content: `第${i}句`,
    timestamp: new Date(START + i * 60_000).toISOString(),
    ...patch,
  };
}
const list = (n: number, from = 0) => Array.from({ length: n }, (_, i) => msg(from + i));
const ids = (l: ConversationMessage[]) => l.map((m) => m.id);

describe('翻页', () => {
  const all = list(10);
  it('往前一页接着给定消息，到头时说明没有更早的', () => {
    expect(ids(pageBefore(all, 5, 3).messages)).toEqual(['m2', 'm3', 'm4']);
    expect(pageBefore(all, 5, 3).hasOlder).toBe(true);
    expect(pageBefore(all, 2, 5)).toMatchObject({ hasOlder: false });
  });
  it('往后与前后文', () => {
    expect(ids(pageAfter(all, 7, 5).messages)).toEqual(['m8', 'm9']);
    expect(pageAfter(all, 7, 5).hasNewer).toBe(false);
    expect(ids(pageAround(all, 0, 2).messages)).toEqual(['m0', 'm1', 'm2']);
  });
  it('id 对不上时按时间找', () => {
    expect(locateMessage(all, 'local', all[4].timestamp)).toBe(4);
    expect(locateMessage(all, 'local')).toBe(-1);
  });
});

describe('搜索', () => {
  it('多个词都要出现，不分大小写，从新到旧，并报告总数', () => {
    const all = [msg(0, { content: 'Hello 上海' }), msg(1, { content: 'hello' }), msg(2, { content: '上海 HELLO' })];
    const r = searchHistory(all, { query: 'hello 上海', title: '鹿汐', limit: 1 });
    expect(r.total).toBe(2);
    expect(r.hits.map((h) => h.id)).toEqual(['m2']);
  });
  it('没有条件时不返回，日期含头不含尾', () => {
    const all = list(5);
    expect(searchHistory(all, { query: '  ', title: 'x' }).total).toBe(0);
    const r = searchHistory(all, { from: START + 60_000, to: START + 180_000, title: 'x' });
    expect(r.hits.map((h) => h.id)).toEqual(['m2', 'm1']);
  });
  it('长消息只截取命中附近', () => {
    const all = [msg(0, { content: `${'前'.repeat(200)}目标${'后'.repeat(200)}` })];
    const { snippet } = searchHistory(all, { query: '目标', title: 'x' }).hits[0];
    expect(snippet).toContain('目标');
    expect(snippet.length).toBeLessThan(100);
  });
});

describe('导出 Markdown', () => {
  it('按天分段，有说话人，不含内心独白', () => {
    const md = historyToMarkdown(
      [msg(0), msg(1, { thought: '秘密想法' }), msg(2000, { mediaCards: [{ type: 'photo', caption: '海边' }] })],
      '鹿汐',
      'UTC'
    );
    expect(md.match(/^## /gm)).toHaveLength(2);
    expect(md).toContain('**鹿汐** 00:01');
    expect(md).toContain('[照片：海边]');
    expect(md).not.toContain('秘密想法');
  });
});

describe('旧消息与实时窗口的接缝', () => {
  const older: OlderMessages = { key: 'k', messages: list(5), hasMore: true };
  it('窗口后移时不留空档，重复处理也不会多出来', () => {
    const once = slideOlder(older, list(10, 5), list(10, 7));
    expect(ids(once!.messages)).toEqual(ids(list(7)));
    expect(slideOlder(once, list(10, 5), list(10, 7))).toBe(once);
    expect(ids(withOlder(once, 'k', list(10, 7)))).toEqual(ids(list(17)));
  });
  it('窗口往回退时不重复', () => {
    const back = slideOlder(older, list(10, 5), list(10, 3));
    expect(ids(withOlder(back, 'k', list(10, 3)))).toEqual(ids(list(13)));
  });
  it('接不上就作废；别的聊天或已清空时不显示', () => {
    expect(slideOlder(older, list(10, 5), list(10, 50))).toBeNull();
    expect(withOlder(older, 'other', list(2, 5))).toHaveLength(2);
    expect(withOlder(older, 'k', [])).toEqual([]);
  });
});
