import fs from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as editNote } from '@/app/api/history/photo-note/route';
import { GET as search } from '@/app/api/history/search/route';
import { historyToMarkdown } from '@/lib/chat/history-query';
import { buildUpstreamMessages } from '@/lib/grok/stream-orchestrator';
import { buildGroupTranscriptForSpeaker } from '@/lib/group/director';
import { GENERATED_MEDIA_DIR } from '@/lib/media/media-dir';
import { parsePhotoNote, rememberPhotos } from '@/lib/media/photo-note';
import { saveUserPhoto } from '@/lib/media/user-photo';
import { buildExtractiveSummary, PROMPT_WINDOW } from '@/lib/persona/conversation-summary';
import { buildRecallDirective, recallEpisodes, worthRecalling } from '@/lib/persona/episodic-recall';
import { storageRepo } from '@/lib/storage/repository';
import type { ConversationMessage } from '@/lib/storage/types';
import { DEFAULT_BACKGROUND_LIMITS } from '@/lib/usage/types';

const slug = 'lu-xi';
const CAT = '一只橘猫趴在窗台上晒太阳';
const jpg = (seed: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, seed)]);
const at = (i: number) => new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString();
const msg = (i: number, extra: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: `随便聊聊 ${i}`, timestamp: at(i), ...extra,
});
const photo = (i: number, imageUrl: string, photoNote?: string, content = '[图片]') =>
  msg(i, { role: 'user', content, imageUrl, ...(photoNote === undefined ? {} : { photoNote }) });
const noteOf = async (id: string) => (await storageRepo.findConversationMessage(slug, id))?.photoNote;
const answer = (text: string) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ choices: [{ message: { content: text } }] }));

beforeEach(async () => {
  await storageRepo.listPersonas();
  await fs.rm(GENERATED_MEDIA_DIR, { recursive: true, force: true });
  await storageRepo.saveConversation(slug, []);
  await storageRepo.saveSettings({ llmApiKey: 'k', llmBaseUrl: 'http://127.0.0.1:9999/v1', backgroundLimits: DEFAULT_BACKGROUND_LIMITS });
});
afterEach(() => vi.restoreAllMocks());

describe('记下照片内容', () => {
  it('只给没写过的照片写；同一张再发不重复调用；你删掉的不再写', async () => {
    const url = (await saveUserPhoto(jpg(1)))!;
    const call = answer(`「${CAT}」`);
    await storageRepo.saveConversation(slug, [photo(0, url), msg(1)]);
    await rememberPhotos({ slug }, [url]);
    expect(await noteOf('m0')).toBe(CAT);
    expect(JSON.stringify(JSON.parse(String(call.mock.calls[0][1]!.body)).messages)).toContain('data:image/jpeg;base64,');

    await storageRepo.appendMessages(slug, [photo(2, url)]);
    await rememberPhotos({ slug }, [url]);
    expect(await noteOf('m2')).toBe(CAT);
    expect(call).toHaveBeenCalledTimes(1);

    const other = (await saveUserPhoto(jpg(2)))!;
    await storageRepo.appendMessages(slug, [photo(4, other, '')]);
    await rememberPhotos({ slug }, [other]);
    expect(await noteOf('m4')).toBe('');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('关掉、调用失败、看不到图：都不记', async () => {
    const url = (await saveUserPhoto(jpg(3)))!;
    await storageRepo.saveConversation(slug, [photo(0, url)]);
    const call = answer(CAT);
    await storageRepo.saveSettings({ backgroundLimits: { ...DEFAULT_BACKGROUND_LIMITS, photoNote: { enabled: false, dailyMax: 0 } } });
    await rememberPhotos({ slug }, [url]);
    expect(call).not.toHaveBeenCalled();
    await storageRepo.saveSettings({ backgroundLimits: DEFAULT_BACKGROUND_LIMITS });
    answer('看不到');
    await rememberPhotos({ slug }, [url]);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 400 }));
    await rememberPhotos({ slug }, [url]);
    expect(await noteOf('m0')).toBeUndefined();
  });

  it('模型的回答：去掉前缀引号，看不到图的各种说法都不算', () => {
    expect(parsePhotoNote('照片内容：“海边的日落，沙滩上写着 2026”')).toBe('海边的日落，沙滩上写着 2026');
    expect(parsePhotoNote('一张菜单，下半部分文字看不清')).toContain('菜单');
    expect(parsePhotoNote('一个没有人的空教室，黑板上写着加油')).toContain('空教室');
    expect(parsePhotoNote('一件没有图案的白色T恤')).toContain('白色');
    for (const no of ['我没有看到任何图片', '看不到', '抱歉，我无法查看图片', '我没有收到照片，请重新发送', "I'm sorry, I can't see the image", '作为语言模型，我不能识别图片', '']) {
      expect(parsePhotoNote(no)).toBe('');
    }
  });

  it('群聊里的照片也记', async () => {
    const group = await storageRepo.createGroup({ name: '照片群', memberSlugs: [slug] });
    const url = (await saveUserPhoto(jpg(4)))!;
    await storageRepo.appendGroupMessages(group.id, [photo(0, url)]);
    answer(CAT);
    await rememberPhotos({ groupId: group.id }, [url]);
    expect((await storageRepo.findGroupMessage(group.id, 'm0'))?.photoNote).toBe(CAT);
  });
});

describe('过后还想得起来', () => {
  const list = [
    photo(0, '/api/media/a.jpg', '一碗牛肉面，上面有香菜'),
    msg(1, { content: '看着好香' }),
    photo(2, '/api/media/b.jpg', CAT, '看我家的'),
    msg(3, { content: '好可爱' }),
    photo(4, '/api/media/c.jpg', '傍晚的海边，天空是粉色的'),
    ...Array.from({ length: 40 }, (_, i) => msg(i + 5, i % 8 === 0 ? { content: '我家猫今天又拆家了' } : {})),
  ];
  const ask = (q: string) =>
    buildRecallDirective(recallEpisodes(list, q, { skipLast: PROMPT_WINDOW }), '鹿汐');

  it('隔了很多条再问，找到对应的那张', () => {
    expect(worthRecalling('那张猫的照片')).toBe(true);
    const cat = ask('还记得上次那张猫的照片吗');
    expect(cat).toContain(`对方：[照片：${CAT}] 看我家的`);
    expect(ask('我上次发的那张海边的图，天是什么颜色')).toContain('粉色');
    expect(ask('之前拍的牛肉面照片')).toContain('香菜');
    expect(ask('那张照片')).toContain('海边');
  });

  it('让 TA 拍新照片、没说过的照片，不乱翻旧照片', () => {
    expect(ask('给我拍张照片')).not.toContain('照片：');
    expect(ask('还记得上次那张雪山的照片吗')).not.toContain('照片：');
  });

  it('上下文、群聊、摘要、导出都带上描述；最近一张仍发真图', async () => {
    const url = (await saveUserPhoto(jpg(5)))!;
    const up = await buildUpstreamMessages([
      { role: 'user', content: '[图片]', imageUrl: '/api/media/b.jpg', photoNote: CAT },
      { role: 'assistant', content: '好可爱' },
      { role: 'user', content: '再看这张', imageUrl: url },
    ]);
    expect(up[0].content).toBe(`[照片：${CAT}]`);
    expect(up[2].content).toHaveLength(2);
    expect(buildGroupTranscriptForSpeaker([list[2]], slug)[0].content).toContain(CAT);
    expect(buildExtractiveSummary('', [list[2]])).toContain('橘猫');
    expect(historyToMarkdown([list[2]], '鹿汐')).toContain(`[图片：${CAT}]`);
  });
});

describe('聊天记录', () => {
  const post = (body: object) =>
    editNote(new Request('http://x/api/history/photo-note', { method: 'POST', body: JSON.stringify(body) }));
  const find = async (q: string) => (await (await search(new Request(`http://x/api/history/search?slug=${slug}&${q}`))).json()).hits;

  it('只看照片、按描述搜；描述可改可删', async () => {
    await storageRepo.saveConversation(slug, [
      photo(0, '/api/media/b.jpg', CAT),
      msg(1, { mediaCards: [{ id: 'c1', type: 'sticker', imageUrl: '/api/media/s.jpg', caption: '哈' } as never] }),
      msg(2, { content: '橘猫真可爱' }),
    ]);
    expect((await find('photos=1')).map((h: { id: string }) => h.id)).toEqual(['m0']);
    expect(await find(`q=${encodeURIComponent('橘猫')}`)).toHaveLength(2);
    expect((await find(`photos=1&q=${encodeURIComponent('窗台')}`))[0]).toMatchObject({ id: 'm0', imageUrl: '/api/media/b.jpg' });

    expect((await (await post({ slug, id: 'm0', note: ' 朋友家的\n猫 ' })).json()).photoNote).toBe('朋友家的 猫');
    expect(await noteOf('m0')).toBe('朋友家的 猫');
    expect((await post({ slug, id: 'm0', note: '' })).status).toBe(200);
    expect(await noteOf('m0')).toBe('');
    expect((await post({ slug, id: 'm2', note: '不是照片' })).status).toBe(404);
    expect(await noteOf('m2')).toBeUndefined();
    expect((await post({ slug, id: 'm0', note: '长'.repeat(101) })).status).toBe(400);
  });
});
