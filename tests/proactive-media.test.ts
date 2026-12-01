import { describe, expect, it } from 'vitest';
import { proactiveMediaAllowance, toPendingMediaCards } from '@/lib/proactive/proactive-media';
import type { RuntimeSettings } from '@/lib/storage/types';

const base = {} as RuntimeSettings;

describe('主动消息带图：设置与卡片状态', () => {
  it('跟随「自动发照片 / 表情包」开关，默认都允许', () => {
    expect(proactiveMediaAllowance(base)).toEqual({ photo: true, sticker: true });
    expect(
      proactiveMediaAllowance({ ...base, enableAutoPhoto: false, enableAutoSticker: true } as RuntimeSettings)
    ).toEqual({ photo: false, sticker: true });
  });

  it('能调模型时标成生成中并带上生图模型；离线或没图时不带', () => {
    const cards = [{ type: 'photo' as const, caption: '晚霞' }];
    expect(toPendingMediaCards(cards, { ...base, imageModel: 'img-x' } as RuntimeSettings, true)).toEqual([
      { type: 'photo', caption: '晚霞', status: 'generating', model: 'img-x' },
    ]);
    expect(toPendingMediaCards(cards, base, false)).toBeUndefined();
    expect(toPendingMediaCards([], base, true)).toBeUndefined();
  });
});
