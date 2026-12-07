import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseChatLog } from '@/lib/parsers';

const llmState = vi.hoisted(() => ({
  canCall: true,
  calls: [] as Array<{ system: string; user: string }>,
}));

vi.mock('@/lib/llm/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/llm/client')>();
  return {
    ...actual,
    resolveLlmConfig: (...args: Parameters<typeof actual.resolveLlmConfig>) => ({
      ...actual.resolveLlmConfig(...args),
      canCall: llmState.canCall,
    }),
    chatCompletion: vi.fn(
      async (_config: unknown, messages: Array<{ role: string; content: string }>) => {
        const system = String(messages[0]?.content ?? '');
        const user = String(messages[1]?.content ?? '');
        llmState.calls.push({ system, user });
        if (system.includes('共同记忆整理员')) {
          const items: Array<{ date: string; event: string; importance: number; quote: string }> = [];
          if (user.includes('去游乐园坐摩天轮')) {
            items.push({
              date: '2024-03-08',
              event: '阿紫约小明一起去游乐园坐摩天轮',
              importance: 4,
              quote: '去游乐园坐摩天轮吧',
            });
          }
          if (user.includes('喝了芋泥波波奶茶')) {
            items.push({
              date: '2024-03-09',
              event: '阿紫在街角买了芋泥波波奶茶',
              importance: 3,
              quote: '喝了芋泥波波奶茶',
            });
          }
          return JSON.stringify(items);
        }
        return '模拟输出';
      }
    ),
  };
});

beforeEach(() => {
  llmState.canCall = true;
  llmState.calls = [];
});

async function load() {
  const { distillPersona } = await import('@/lib/persona/distiller');
  const { appendChatLogToPersona, loadCorpus, mergeCorpusData } = await import(
    '@/lib/persona/corpus'
  );
  const { storageRepo } = await import('@/lib/storage/repository');
  const { GET, DELETE } = await import('@/app/api/personas/[slug]/corpus/route');
  const { POST: mergePost } = await import('@/app/api/persona/merge/route');
  return {
    distillPersona,
    appendChatLogToPersona,
    loadCorpus,
    mergeCorpusData,
    storageRepo,
    GET,
    DELETE,
    mergePost,
  };
}

const INITIAL_CHAT = [
  '2024-03-01 10:00:00 小明: 今天去看展吗',
  '2024-03-01 10:01:00 阿紫: 芜湖走起呀',
  '2024-03-01 10:01:20 阿紫: 下午两点门口见',
  '2024-03-02 20:00:00 小明: 到家了没',
  '2024-03-02 20:01:00 阿紫: 刚到家，累瘫了',
].join('\n');

const APPEND_PARTIAL_OVERLAP_CHAT = [
  // 与初始聊天重叠的两条
  '2024-03-01 10:01:00 阿紫: 芜湖走起呀',
  '2024-03-02 20:01:00 阿紫: 刚到家，累瘫了',
  // 全新的两条事件对话
  '2024-03-08 14:00:00 小明: 周末去哪里玩',
  '2024-03-08 14:01:00 阿紫: 去游乐园坐摩天轮吧',
  '2024-03-09 18:30:00 小明: 今天喝啥',
  '2024-03-09 18:31:00 阿紫: 喝了芋泥波波奶茶，超开心',
].join('\n');

describe('PR-4 给已有角色追加聊天记录', () => {
  it('mergeCorpusData 精确去重合并，全量重复时新增为 0', async () => {
    const { mergeCorpusData } = await load();
    const first = mergeCorpusData(null, parseChatLog(INITIAL_CHAT), {
      targetName: '阿紫',
      selfName: '小明',
      filenames: ['part1.txt'],
    });
    expect(first.addedTargetCount).toBe(3);
    expect(first.duplicateCount).toBe(0);

    const overlap = mergeCorpusData(first.mergedCorpus, parseChatLog(APPEND_PARTIAL_OVERLAP_CHAT), {
      targetName: '阿紫',
      selfName: '小明',
      filenames: ['part2.txt'],
    });
    expect(overlap.duplicateCount).toBe(2);
    expect(overlap.addedTargetCount).toBe(2);
    expect(overlap.mergedCorpus.stats.targetText).toBe(5);
    expect(overlap.mergedCorpus.source.filenames).toEqual(['part1.txt', 'part2.txt']);

    const fullDup = mergeCorpusData(first.mergedCorpus, parseChatLog(INITIAL_CHAT), {
      targetName: '阿紫',
      selfName: '小明',
    });
    expect(fullDup.addedTargetCount).toBe(0);
    expect(fullDup.duplicateCount).toBe(3);
    expect(fullDup.newMessagesForMemory).toHaveLength(0);
  });

  it('只对新增聊天跑记忆 map，全量重复时不调模型；且保留原人设主体并支持快照回滚', async () => {
    llmState.canCall = false;
    const { distillPersona, appendChatLogToPersona, storageRepo } = await load();
    const created = await distillPersona({
      name: '追加测试阿紫',
      targetSpeaker: '阿紫',
      selfName: '小明',
      chatLogText: INITIAL_CHAT,
      ensureUniqueSlug: true,
    });
    const slug = created.persona.slug;
    const originalPersonaMd = created.persona.personaMd;
    const originalMemoriesMd = created.persona.memoriesMd;

    // 1. 全量重复追加：0 次记忆 map 模型调用，人设主体不动
    llmState.canCall = true;
    llmState.calls = [];
    const dupRes = await appendChatLogToPersona(slug, {
      chatLogText: INITIAL_CHAT,
      targetSpeaker: '阿紫',
      selfName: '小明',
    });
    expect(dupRes.addedTargetCount).toBe(0);
    expect(dupRes.duplicateCount).toBe(3);
    expect(llmState.calls).toHaveLength(0);
    expect(dupRes.stageLog.find((s) => s.id === 'memories')?.status).toBe('skipped');
    expect(dupRes.persona.personaMd).toBe(originalPersonaMd);

    // 2. 部分重叠 + 新事件追加：只对新增部分跑 map，合并新记忆，保留 Layer 0-5 主体
    llmState.calls = [];
    const appended = await appendChatLogToPersona(slug, {
      chatLogText: APPEND_PARTIAL_OVERLAP_CHAT,
      targetSpeaker: '阿紫',
      selfName: '小明',
      chatLogFilenames: ['part2.txt'],
    });
    expect(appended.addedTargetCount).toBe(2);
    expect(appended.duplicateCount).toBe(2);
    expect(llmState.calls.length).toBeGreaterThanOrEqual(1);
    const mapUser = llmState.calls.map((c) => c.user).join('\n');
    expect(mapUser).toContain('去游乐园坐摩天轮吧');
    expect(mapUser).not.toContain('今天去看展吗');

    expect(appended.persona.personaMd).toContain('## Layer 0');
    expect(appended.persona.personaMd).toContain('## 从新聊天记录补充的观察');
    expect(appended.persona.memoriesMd).toContain('去游乐园坐摩天轮');
    expect(appended.persona.memoriesMd).toContain('芋泥波波奶茶');

    // 3. 验证自动创建了回滚快照，且回滚能恢复原人设与记忆
    expect(appended.snapshot?.kind).toBe('auto');
    expect(appended.snapshot?.reason).toBe('追加聊天记录前');
    const snapshots = await storageRepo.listSnapshots(slug);
    const autoSnap = snapshots.find((s) => s.id === appended.snapshot?.id);
    expect(autoSnap).toBeDefined();

    const rolledBack = await storageRepo.rollbackSnapshot(slug, autoSnap!.id);
    expect(rolledBack?.personaMd).toBe(originalPersonaMd);
    expect(rolledBack?.memoriesMd).toBe(originalMemoriesMd);
  });

  it('性格微调严格受 baselineTraits ± 0.20 护栏约束', async () => {
    llmState.canCall = false;
    const { distillPersona, appendChatLogToPersona } = await load();
    const created = await distillPersona({
      name: '护栏测试角色',
      targetSpeaker: '阿紫',
      selfName: '小明',
      chatLogText: INITIAL_CHAT,
      ensureUniqueSlug: true,
    });
    const slug = created.persona.slug;
    const baselineExtraversion = created.persona.spec!.baselineTraits!.extraversion;

    // 连续多次尝试往同一方向推极端 delta
    for (let i = 0; i < 6; i += 1) {
      await appendChatLogToPersona(slug, {
        chatLogText: `2024-04-0${i + 1} 10:00:00 阿紫: 新的发言 ${i}`,
        targetSpeaker: '阿紫',
        selfName: '小明',
        traitDeltas: { extraversion: 0.08 },
      });
    }

    const { storageRepo } = await load();
    const after = await storageRepo.getPersona(slug);
    const finalExtraversion = after!.spec!.traits!.extraversion;
    expect(finalExtraversion).toBeLessThanOrEqual(Number((baselineExtraversion + 0.2).toFixed(2)) + 0.001);
  });

  it('GET 和 DELETE /api/personas/[slug]/corpus 返回概况与删除语料且不影响人设', async () => {
    llmState.canCall = false;
    const { distillPersona, loadCorpus, storageRepo, GET, DELETE } = await load();
    const created = await distillPersona({
      name: '语料接口测试',
      targetSpeaker: '阿紫',
      selfName: '小明',
      chatLogText: INITIAL_CHAT,
      ensureUniqueSlug: true,
    });
    const slug = created.persona.slug;

    const getRes = await GET(new Request(`http://localhost/api/personas/${slug}/corpus`), {
      params: Promise.resolve({ slug }),
    });
    const getBody = (await getRes.json()) as {
      success: boolean;
      exists: boolean;
      summary: { targetName: string; targetText: number; targetLines?: unknown } | null;
    };
    expect(getBody.success).toBe(true);
    expect(getBody.exists).toBe(true);
    expect(getBody.summary?.targetName).toBe('阿紫');
    expect(getBody.summary?.targetText).toBe(3);
    // 绝不把原始发言列表吐给前端
    expect(getBody.summary?.targetLines).toBeUndefined();

    const delRes = await DELETE(
      new Request(`http://localhost/api/personas/${slug}/corpus`, { method: 'DELETE' }),
      { params: Promise.resolve({ slug }) }
    );
    const delBody = (await delRes.json()) as { success: boolean; deleted: boolean };
    expect(delBody).toEqual({ success: true, deleted: true });
    expect(await loadCorpus(slug)).toBeNull();

    // 删除原始语料不影响已蒸馏的人设与记忆
    const stillThere = await storageRepo.getPersona(slug);
    expect(stillThere?.personaMd).toBe(created.persona.personaMd);
    expect(stillThere?.memoriesMd).toBe(created.persona.memoriesMd);
  });

  it('POST /api/persona/merge 保留 correction 分支，纯文本追加返回 400 指引新接口', async () => {
    llmState.canCall = false;
    const { distillPersona, mergePost } = await load();
    const created = await distillPersona({
      name: 'Merge保留测试',
      ensureUniqueSlug: true,
    });
    const slug = created.persona.slug;

    const plainRes = await mergePost(
      new Request('http://localhost/api/persona/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, newData: { personaUpdate: '旧方式' } }),
      })
    );
    expect(plainRes.status).toBe(400);

    const corrRes = await mergePost(
      new Request('http://localhost/api/persona/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug,
          correction: { original: '好的', reason: '别用客服腔', type: 'style' },
        }),
      })
    );
    expect(corrRes.status).toBe(200);
    const corrBody = (await corrRes.json()) as { success: boolean };
    expect(corrBody.success).toBe(true);
  });
});
