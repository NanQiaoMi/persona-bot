import { fs, path } from '@/lib/node-io';

/** 读取时发现损坏、已改名留存的数据文件 */
export interface DamagedFile {
  id: string;
  /** 属于哪个角色或群；全局文件没有 */
  owner?: string;
  /** 坏的是什么，例如「聊天记录」 */
  label: string;
  /** 对使用有什么影响 */
  effect: string;
  /** 原文件现在的位置（相对数据目录） */
  file: string;
  /** 发现的时间（ISO） */
  at: string;
}

const NAME_RE = /^([a-z-]+\.json)\.corrupt-(\d{13})-[0-9a-f]{8}$/;

const KINDS: Record<string, [label: string, effect: string]> = {
  'conversations.json': ['聊天记录', '最近的聊天可能看不到了，更早归档的不受影响'],
  'meta.json': ['角色资料', '部分资料已回到默认值'],
  'emotion.json': ['情绪状态', '情绪已回到平静，其他不受影响'],
  'corrections.json': ['纠偏记录', '之前的纠偏暂时不起作用'],
  'spec.json': ['性格与说话习惯', '学到的习惯暂时不起作用'],
  'memory-state.json': ['聊天摘要与待关心的事', '会随着聊天重新积累'],
  'moments.json': ['朋友圈', '以前的动态可能看不到了'],
  'my-moments.json': ['你发的朋友圈', '以前发的可能看不到了'],
  'assets.json': ['场景素材', '保存过的素材可能看不到了'],
  'world.json': ['世界设定', '会随着聊天重新归纳'],
  'dates.json': ['日子与提醒', '记下的提醒和生日暂时不会响，请重新添加'],
  'daily-life.json': ['今日生活', '会自动重新生成'],
  'corpus.json': ['原始语料', '不影响已有的人设与记忆'],
  'group.json': ['群资料', '这个群可能暂时不显示'],
  'settings.json': ['设置', '已回到默认设置，请重新检查模型地址和密钥'],
  'proactive-outreach.json': ['主动消息记录', '只影响今天的次数统计'],
};

async function scan(dir: string, shownAs: string, ownerId?: string): Promise<Array<DamagedFile & { ownerId?: string }>> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  return names.flatMap((name) => {
    const m = name.match(NAME_RE);
    if (!m) return [];
    const [label, effect] = KINDS[m[1]] ?? ['数据文件', '相关内容可能暂时看不到'];
    const file = `${shownAs}/${name}`;
    return [{ id: file, label, effect, file, at: new Date(Number(m[2])).toISOString(), ownerId }];
  });
}

async function subdirs(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory()).map((e) => e.name);
}

/** 列出所有损坏留存的文件，新的在前。只看文件名，不读内容 */
export async function listDamagedFiles(
  roots: { exesDir: string; dataDir: string },
  nameOf: (kind: 'persona' | 'group', id: string) => Promise<string | undefined>
): Promise<DamagedFile[]> {
  const groupsDir = path.join(roots.dataDir, 'groups');
  const [slugs, groupIds] = await Promise.all([subdirs(roots.exesDir), subdirs(groupsDir)]);
  const [global, personas, groups] = await Promise.all([
    scan(roots.dataDir, '.data'),
    Promise.all(slugs.map((s) => scan(path.join(roots.exesDir, s), `exes/${s}`, s))),
    Promise.all(groupIds.map((g) => scan(path.join(groupsDir, g), `.data/groups/${g}`, g))),
  ]);
  const withOwner = (kind: 'persona' | 'group', lists: Array<Array<DamagedFile & { ownerId?: string }>>) =>
    lists.flat().map(async ({ ownerId, ...item }) => ({
      ...item,
      owner: (await nameOf(kind, ownerId!).catch(() => undefined)) || ownerId,
    }));
  const all = await Promise.all([...global, ...withOwner('persona', personas), ...withOwner('group', groups)]);
  return all.sort((a, b) => b.at.localeCompare(a.at));
}
