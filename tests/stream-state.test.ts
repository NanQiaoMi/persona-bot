import { describe, expect, it } from 'vitest';
import { applyStreamPayload, type StreamingState } from '@/lib/chat/stream-state';

const base: StreamingState = {
  isSearching: true,
  thought: '',
  thoughtDurationMs: 0,
  isStreamingThought: true,
  reply: '',
  bursts: [],
  mediaCards: [],
};

describe('流式进度', () => {
  it('已经停止或切走（没有进度）时，任何事件都不会让它重新出现', () => {
    for (const type of ['status', 'search', 'thought', 'media', 'reply', 'message_part']) {
      expect(applyStreamPayload(null, { type })).toBeNull();
    }
  });

  it('搜索 → 内心活动 → 正文，状态依次切换', () => {
    const searched = applyStreamPayload(base, { type: 'search', status: 'done', query: '天气', results: [] })!;
    expect(searched).toMatchObject({ isSearching: false, searchQuery: '天气', searchResults: [] });
    const thinking = applyStreamPayload(searched, { type: 'thought', fullThought: '嗯', durationMs: 12 })!;
    expect(thinking).toMatchObject({ thought: '嗯', thoughtDurationMs: 12, isStreamingThought: true });
    const replying = applyStreamPayload({ ...thinking, statusText: '在输入' }, { type: 'reply', fullReply: '晴', bursts: ['晴'] })!;
    expect(replying).toMatchObject({ reply: '晴', bursts: ['晴'], isStreamingThought: false, thought: '嗯' });
    expect(replying.statusText).toBeUndefined();
    expect(applyStreamPayload(replying, { type: 'reply', fullReply: '晴天' })!.bursts).toEqual(['晴']);
  });

  it('一段说完后清空正文；还有下一段才显示谁在输入', () => {
    const prev = { ...base, reply: '第一段', thought: '想', bursts: ['第一段'], searchQuery: 'q' };
    const more = applyStreamPayload(prev, { type: 'message_part', hasMore: true }, '夏柚')!;
    expect(more).toMatchObject({ reply: '', thought: '', bursts: [], statusText: '夏柚 正在输入...', isSearching: false });
    expect(more.searchQuery).toBeUndefined();
    expect(applyStreamPayload(prev, { type: 'message_part', hasMore: false }, '夏柚')!.statusText).toBeUndefined();
  });

  it('不影响进度的事件原样返回，不触发重画', () => {
    expect(applyStreamPayload(base, { type: 'emotion' })).toBe(base);
    expect(applyStreamPayload(base, { type: 'media' })).toBe(base);
  });
});
