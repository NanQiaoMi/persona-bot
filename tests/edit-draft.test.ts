import { describe, expect, it } from 'vitest';
import { readEditDrafts, writeEditDraft } from '@/lib/chat/edit-draft';

function memoryStorage(initial?: string) {
  let value: string | null = initial ?? null;
  return { getItem: () => value, setItem: (_k: string, v: string) => void (value = v) };
}

describe('改到一半的字存在本机', () => {
  it('按聊天分别保存，删掉一个不影响别的', () => {
    const storage = memoryStorage();
    writeEditDraft('chat:lu-xi', { at: 't1', text: '改成这样' }, storage);
    writeEditDraft('group:g1', { at: 't2', text: '' }, storage);
    writeEditDraft('chat:lu-xi', { at: 't1', text: '再改' }, storage);
    expect(readEditDrafts(storage)).toEqual({
      'chat:lu-xi': { at: 't1', text: '再改' },
      'group:g1': { at: 't2', text: '' },
    });
    writeEditDraft('chat:lu-xi', null, storage);
    expect(Object.keys(readEditDrafts(storage))).toEqual(['group:g1']);
  });

  it('内容坏了、存不进去都不报错，只留最近的 20 份', () => {
    expect(readEditDrafts(memoryStorage('{坏的'))).toEqual({});
    expect(readEditDrafts(memoryStorage('{"chat:a":"旧格式","chat:b":null}'))).toEqual({});
    expect(() =>
      writeEditDraft('chat:a', { at: 't', text: '字' }, { getItem: () => null, setItem: () => { throw new Error('满了'); } })
    ).not.toThrow();
    const storage = memoryStorage();
    for (let i = 0; i < 25; i += 1) writeEditDraft(`chat:${i}`, { at: 't', text: '字' }, storage);
    expect(Object.keys(readEditDrafts(storage))).toHaveLength(20);
    expect(readEditDrafts(storage)['chat:24']).toBeTruthy();
  });
});
