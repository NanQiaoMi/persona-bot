import { describe, expect, it } from 'vitest';
import { regenerableReplyId } from '@/lib/chat/last-turn';
import { parseQuote, QUOTE_TEXT_LIMIT, quoteOf, withQuoteContext } from '@/lib/chat/quote';
import { buildStreamRequestBody } from '@/lib/chat/switch-sync';
import { buildUpstreamMessages } from '@/lib/grok/stream-orchestrator';
import { buildGroupTranscriptForSpeaker } from '@/lib/group/director';
import type { ConversationMessage } from '@/lib/storage/types';

const msg = (id: string, role: 'user' | 'assistant', extra: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id,
  role,
  content: id,
  timestamp: '2026-12-23T00:00:00.000Z',
  ...extra,
});
const quote = { id: 'a1', name: '鹿汐', text: '周六去外滩' };

describe('引用消息', () => {
  it('长文截短，图片也能引用，空消息不行', () => {
    expect(quoteOf(msg('a', 'assistant', { content: 'x'.repeat(500) }), '鹿汐')?.text).toHaveLength(QUOTE_TEXT_LIMIT + 1);
    expect(quoteOf(msg('a', 'user', { content: '', imageUrl: '/x.png' }), '我')?.text).toBe('[图片]');
    expect(quoteOf(msg('a', 'user', { content: ' ' }), '我')).toBeNull();
  });

  it('接口收到格式不对的引用：当作没有引用', () => {
    expect(parseQuote(quote)).toEqual(quote);
    for (const bad of [null, 'x', {}, { ...quote, text: 1 }, { ...quote, text: ' ' }, { ...quote, id: '' }]) {
      expect(parseQuote(bad)).toBeUndefined();
    }
    expect(parseQuote({ ...quote, text: 'x'.repeat(9999) })!.text.length).toBeLessThanOrEqual(QUOTE_TEXT_LIMIT + 1);
  });

  it('请求带上引用；模型看得到引用的原话，消息正文本身不变', async () => {
    const said = msg('u1', 'user', { content: '几点？', quote });
    const body = buildStreamRequestBody({ slug: 'lu-xi', groupId: null, mode: 'fun', thinkMode: false, deepSearch: false, messages: [said] });
    expect(JSON.parse(JSON.stringify(body)).messages[0]).toMatchObject({ content: '几点？', quote });
    const [up] = await buildUpstreamMessages([said]);
    expect(up.content).toBe('（引用「鹿汐」之前说的「周六去外滩」来回复）\n几点？');
    expect(withQuoteContext(msg('u', 'user'))).toBe('u');
    const [turn] = buildGroupTranscriptForSpeaker([said], 'chen-ye');
    expect(turn.content).toContain('周六去外滩');
  });
});

describe('可以重新生成的回复', () => {
  it('只认最后一轮，跳过 TA 主动发来的和没有文字的', () => {
    const list = [msg('u1', 'user'), msg('a1', 'assistant'), msg('u2', 'user'), msg('a2', 'assistant'), msg('a3', 'assistant')];
    expect(regenerableReplyId(list)).toBe('a3');
    expect(regenerableReplyId([...list, msg('p', 'assistant', { proactive: 'tick' })])).toBe('a3');
    expect(regenerableReplyId([...list, msg('u3', 'user')])).toBeNull();
    expect(regenerableReplyId([msg('u', 'user'), msg('p', 'assistant', { proactive: 'tick' })])).toBeNull();
    expect(regenerableReplyId([msg('a', 'assistant')])).toBeNull();
  });
});
