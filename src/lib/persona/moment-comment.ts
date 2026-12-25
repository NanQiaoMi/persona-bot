import { chatCompletion, type LlmConfig } from '@/lib/llm/client';
import type { MomentComment, PersonaRecord } from '@/lib/storage/types';

/** 整理模型写的一句评论；不想说或答非所问时返回空 */
export function tidyComment(raw: string, name: string): string {
  const unquote = (s: string) => s.replace(/^["'「『“]+|["'」』”]+$/g, '').trim();
  const text = unquote(raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim().split('\n')[0]);
  const named = text.startsWith(`${name}：`) || text.startsWith(`${name}:`);
  const body = named ? unquote(text.slice(name.length + 1).trim()) : text;
  return /^[（(【[]?(跳过|不评论)[)）】\]]?[。.]?$/.test(body) ? '' : body.slice(0, 120);
}

/**
 * 以某个角色的口吻在朋友圈评论区说一句。写不出时返回空或抛错，由调用方决定怎么办，这里不给套话。
 * 评论区别人也看得到，所以只给人设，不带你们单聊的记忆。
 */
export async function writeMomentComment(
  llm: LlmConfig,
  persona: PersonaRecord,
  params: { owner: '你' | '对方'; post: string; thread: MomentComment[]; background?: boolean }
): Promise<string> {
  const thread = params.thread.slice(-6).map((c) => `${c.isUser ? '对方' : '你'}：${c.content}`);
  const raw = await chatCompletion(
    llm,
    [
      {
        role: 'system',
        content: `${persona.personaMd.slice(0, 1400)}\n你是「${persona.name}」，正在微信朋友圈的评论区说话。只输出 1 句 4~40 字的自然口语，符合你的性格和你们的关系；不要引号、名字前缀和 AI 客套。评论区别人也看得到，不要提你们私下聊过的事。`,
      },
      {
        role: 'user',
        content: [
          `${params.owner}发的朋友圈：「${params.post}」`,
          thread.length ? `你们在这条下面的对话：\n${thread.join('\n')}` : '',
          thread.length ? '接着对方最后一句回复：' : '写下你的评论；没什么想说的就只回「跳过」：',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ],
    { purpose: 'moments', background: params.background, temperature: 0.85, timeoutMs: 20_000 }
  );
  return tidyComment(raw, persona.name);
}
