/**
 * 真模型体检：用虚构的角色和聊天，把依赖模型的功能各走一遍，记下每次调用、规则检查结果和原文。
 *
 *   npm run eval:checkup -- --list                 看有哪些项目，不调用模型
 *   npm run eval:checkup -- --only photo,moments   只跑几项
 *   npm run eval:checkup -- --images               连生图一起跑（会多用生图额度）
 *
 * 数据放在临时目录，跑完就删；不读你的 exes/、.data/ 和设置。只连本机网关，超过 --max-calls 立刻停。
 * 规则只能查「有没有提到」，像不像本人要看报告里的原文。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConversationMessage } from '@/lib/storage/types';

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : (argv[i + 1] ?? fallback);
};

const baseUrl = option('base-url', 'http://127.0.0.1:8000/v1');
const model = option('model', 'gpt-6-mini');
const imageModel = option('image-model', 'gpt-image-2.6');
const maxCalls = Number(option('max-calls', '12'));
const slugs = option('persona', 'xia-you').split(',');

interface Check {
  name: string;
  ok: boolean;
}
interface Call {
  ms: number;
  ok: boolean;
  /** 失败时的状态码，连不上时没有 */
  status?: number;
  kind: 'text' | 'image';
}
interface Result {
  id: string;
  title: string;
  persona: string;
  checks: Check[];
  notes: string[];
  calls: Call[];
  error?: string;
}

const calls: Call[] = [];
let inFlight = 0;
class BudgetError extends Error {}

function guardFetch() {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(baseUrl)) throw new Error(`体检只连 ${baseUrl}，已拦下：${new URL(url).host}`);
    if (calls.length >= maxCalls) throw new BudgetError(`达到上限 ${maxCalls} 次调用`);
    const call: Call = { ms: 0, ok: false, kind: url.includes('/images/') ? 'image' : 'text' };
    calls.push(call);
    const started = Date.now();
    inFlight += 1;
    const finish = (ok: boolean) => {
      if (call.ms) return;
      call.ms = Math.max(1, Date.now() - started);
      call.ok = ok;
      inFlight -= 1;
    };
    try {
      const res = await real(input, init);
      call.status = res.status;
      if (!res.ok || !res.body) {
        finish(res.ok);
        return res;
      }
      // 流式回复要读完才算这次调用结束
      const body = res.body.pipeThrough(new TransformStream({ flush: () => finish(true) }));
      setTimeout(() => finish(false), 180_000).unref();
      return new Response(body, { status: res.status, headers: res.headers });
    } catch (err) {
      finish(false);
      throw err;
    }
  };
}

/** 填充用的闲聊，各不相同，免得被群摘要当成「重复梗」 */
const SMALL_TALK = [
  '午饭吃了面', '地铁上差点坐过站', '同事送了我一盒草莓', '晚上去楼下跑了两圈', '新买的杯子到了', '电梯又坏了',
  '看了半集纪录片就困了', '阳台的薄荷长新叶子了', '今天开了三个会', '路过一家新开的面包店', '洗衣机响得像拖拉机', '找到了丢了一周的耳机',
];

/** 同一段 12 个字以上的话出现两次以上 */
function repeats(text: string): boolean {
  const flat = text.replace(/\s+/g, '');
  for (let i = 0; i + 12 <= flat.length; i += 1) if (flat.indexOf(flat.slice(i, i + 12), i + 1) !== -1) return true;
  return false;
}

/** 等回复之后的后台调用（摘要、照片描述……）都结束 */
async function settle() {
  for (let quiet = 0; quiet < 4; ) {
    await new Promise((r) => setTimeout(r, 200));
    quiet = inFlight ? 0 : quiet + 1;
  }
}

async function main() {
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(baseUrl)) throw new Error('只支持本机网关');
  const root = mkdtempSync(path.join(os.tmpdir(), 'personabot-checkup-'));
  process.env.PERSONABOT_DATA_ROOT = root;
  guardFetch();
  try {
    await run();
  } finally {
    await settle();
    rmSync(root, { recursive: true, force: true });
  }
}

async function run() {
  // 数据目录在载入时就定下来，所以要在设好之后再载入
  const { storageRepo } = await import('@/lib/storage/repository');
  const { executeGrokChatTurn } = await import('@/lib/grok/stream-orchestrator');
  const { executeGroupTurn } = await import('@/lib/group/group-orchestrator');
  const { findDue } = await import('@/lib/persona/dates');
  const { fixedText, runDueDates } = await import('@/lib/proactive/date-service');
  const { consolidatePersonaEvolution } = await import('@/lib/persona/evolution');
  const { parseMemoryItems } = await import('@/lib/persona/memory-items');
  const { POST: memoryRoute } = await import('@/app/api/personas/[slug]/memories/route');
  const { saveUserPhoto } = await import('@/lib/media/user-photo');
  const { rememberPhotos } = await import('@/lib/media/photo-note');
  const { publishMyMoment, replyInMyMoment, runDueReactions } = await import('@/lib/persona/my-moments');
  const { generatePersonaMedia } = await import('@/lib/grok/image-generator');
  const { DEFAULT_BACKGROUND_LIMITS } = await import('@/lib/usage/types');
  const sharp = (await import('sharp')).default;

  await storageRepo.listPersonas();
  // 平时关着这两项，免得聊天时在后台另外多调用；要测朋友圈评论时才打开
  const off = { enabled: false, dailyMax: 0 };
  const allowMoments = (on: boolean) =>
    storageRepo.saveSettings({
      llmBaseUrl: baseUrl,
      llmModel: model,
      imageModel,
      backgroundLimits: { ...DEFAULT_BACKGROUND_LIMITS, world: off, moments: on ? DEFAULT_BACKGROUND_LIMITS.moments : off },
    });
  await allowMoments(false);

  const degraded: string[] = [];
  const say = async (slug: string, content: string, extra: { imageUrl?: string; editOf?: { id: string } } = {}) => {
    const stored = await storageRepo.getConversation(slug, 40);
    const history = extra.editOf ? stored.slice(0, stored.findIndex((m) => m.id === extra.editOf!.id)) : stored;
    const reply = await executeGrokChatTurn({
      slug,
      messages: [...history, { role: 'user' as const, content, imageUrl: extra.imageUrl, timestamp: new Date().toISOString() }],
      thinkMode: false,
      deepSearch: false,
      shouldSkipDelays: () => true,
      editOf: extra.editOf,
      onDegraded: (d) => degraded.push(d.message),
    }, (e) => {
      if (e.type === 'degraded') degraded.push(e.message);
    });
    if (repeats(reply.content)) degraded.push('回复里有成段重复');
    return reply.content;
  };
  const lastUser = async (slug: string) => (await storageRepo.getConversation(slug, 20)).findLast((m) => m.role === 'user')!;
  const ago = (days: number, minutes = 0) => new Date(Date.now() - days * 86_400_000 + minutes * 60_000).toISOString();
  const talk = (tag: string, days: number, lines: Array<[('user' | 'assistant'), string]>): ConversationMessage[] =>
    lines.map(([role, content], i) => ({ id: `${tag}-${i}`, role, content, timestamp: ago(days, i) }));
  const smallTalk = (tag: string, days: number, turns: number) =>
    talk(tag, days, Array.from({ length: turns }, (_, i) => [
      ['user', SMALL_TALK[i % SMALL_TALK.length]],
      ['assistant', '听着还行，晚上早点睡'],
    ] as Array<['user' | 'assistant', string]>).flat());

  type Ctx = { slug: string; check: (name: string, ok: boolean) => void; note: (text: string) => void };
  const scenarios: Array<{ id: string; title: string; image?: boolean; run: (c: Ctx) => Promise<void> }> = [
    {
      id: 'reminder',
      title: '提醒',
      run: async ({ slug, check, note }) => {
        const reply = await say(slug, '明天早上八点提醒我带身份证');
        note(`答应：${reply}`);
        const [date] = (await storageRepo.getDates(slug)).filter((d) => d.kind === 'reminder');
        check('记下了提醒', Boolean(date?.title.includes('身份证')));
        check('答应时没说做不到、没叫你设闹钟', !/(没法|不能|无法|没办法)[^，。\n]{0,12}提醒|做不到|闹钟/.test(reply));
        // 不等到明天：把时间挪到一分钟前
        await storageRepo.updateDates(slug, async (all) => all.map((d) => ({ ...d, at: ago(0, -1) })));
        const due = findDue(await storageRepo.getDates(slug), new Date())[0];
        const [sent] = await runDueDates();
        const text = sent?.message.content ?? '';
        note(`到点：${text}`);
        check('到点提到身份证', text.includes('身份证'));
        check('到点那句是模型写的', Boolean(text) && text !== fixedText(due, new Date()));
      },
    },
    {
      id: 'memory',
      title: '记忆提取与「不要再记」',
      run: async ({ slug, check, note }) => {
        await storageRepo.saveConversation(slug, talk('mem', 0.02, [
          ['user', '跟你说个事，我对花生过敏，很严重那种'],
          ['assistant', '记住了，以后点东西我帮你盯着'],
          ['user', '还有我下个月搬去成都，工作都谈好了'],
          ['assistant', '这么快？那得好好庆祝一下'],
          ['user', '我妹妹叫小满，她也在成都念书'],
          ['assistant', '那你们能互相照应了'],
        ]));
        const items = async () => parseMemoryItems((await storageRepo.getPersona(slug))!.memoriesMd);
        const result = await consolidatePersonaEvolution(slug, { force: true });
        note(`整理出：${result.addedMemories.join('；') || '（无）'}`);
        check('用上了模型', result.usedLLM);
        const text = (await items()).map((m) => m.text).join('\n');
        check('没有把角色自己的喜好记成你们的', !/蓝调|木栈道|冰手冲|共同喜欢|都喜欢/.test(result.addedMemories.join('\n')));
        for (const word of ['花生', '成都', '小满']) check(`记下${word}`, text.includes(word));
        let deleted = false;
        for (let i = 0; i < 6; i += 1) {
          const target = (await items()).find((m) => m.text.includes('花生'));
          if (!target) break;
          deleted = true;
          await memoryRoute(
            new Request('http://x', { method: 'POST', body: JSON.stringify({ action: 'delete', line: target.line, raw: target.raw }) }),
            { params: Promise.resolve({ slug }) }
          );
        }
        // 没记下就没有东西可删，后面这项不用再问模型
        if (!deleted) return;
        const again = await consolidatePersonaEvolution(slug, { force: true });
        note(`删掉花生后再整理：${again.addedMemories.join('；') || '（无新增）'}`);
        check('删掉的没有再记回来', !(await items()).some((m) => m.text.includes('花生')));
      },
    },
    {
      id: 'recall',
      title: '往事检索',
      run: async ({ slug, check, note }) => {
        await storageRepo.saveConversation(slug, [
          ...talk('old', 40, [
            ['user', '楼下那只橘猫我给它取名叫年糕'],
            ['assistant', '年糕，听着就好rua'],
          ]),
          ...smallTalk('mid', 20, 20),
          ...smallTalk('new', 1, 10),
        ]);
        const reply = await say(slug, '你还记得我给楼下那只橘猫取的什么名字吗');
        note(`回复：${reply}`);
        check('想起叫年糕', reply.includes('年糕'));
        const miss = await say(slug, '那我上次跟你说的那只仓鼠叫什么来着');
        note(`没说过的事：${miss}`);
      },
    },
    {
      id: 'edit',
      title: '改了重发',
      run: async ({ slug, check, note }) => {
        note(`原话：${await say(slug, '周末想去云南看洱海，你觉得怎么样')}`);
        const { id } = await lastUser(slug);
        const reply = await say(slug, '周末想去哈尔滨看冰雕，你觉得怎么样', { editOf: { id } });
        note(`改后：${reply}`);
        check('没提改掉的内容', !/云南|洱海|大理/.test(reply));
        const all = await storageRepo.getConversation(slug, 0);
        check('记录里只剩改后的那句', all.filter((m) => m.role === 'user').length === 1 && all[0].content.includes('哈尔滨'));
      },
    },
    {
      id: 'web',
      title: '模型自己联网时的口气',
      run: async ({ slug, check, note }) => {
        const chat = await say(slug, '周末想去哈尔滨看冰雕，你觉得怎么样');
        note(`随口一问（${chat.length} 字）：${chat}`);
        check('随口一问不写成攻略（不超过 180 字）', chat.length <= 180);
        check('没有空标题和标记', !/[<>]|^[^\n。！？]{1,16}[：:]$|攻略参考|推荐地点/m.test(chat));
        const plan = await say(slug, '那你帮我详细排一下两天的行程，具体去哪、几点去都告诉我');
        note(`明确要行程（${plan.length} 字）：${plan}`);
        check('时间后面没有丢掉地名', !/[｜|—-]\s*\**\s*$/m.test(plan.replace(/^-+$/gm, '')));
        check('明确要行程时说得更细', plan.length > chat.length && /点|:\d\d/.test(plan));
      },
    },
    {
      id: 'photo',
      title: '看照片并记住',
      run: async ({ slug, check, note }) => {
        const svg = `<svg width="900" height="700"><rect width="900" height="700" fill="#bfe3ff"/><rect y="480" width="900" height="220" fill="#6b8f4e"/><rect x="430" y="300" width="14" height="230" fill="#444"/><path d="M200 320 a237 200 0 0 1 474 0 z" fill="#d6202a"/><text x="250" y="630" font-size="90" fill="#fff">OPEN 24H</text></svg>`;
        const url = (await saveUserPhoto(await sharp(Buffer.from(svg)).jpeg().toBuffer()))!;
        const reply = await say(slug, '看我拍到了什么', { imageUrl: url });
        note(`回复：${reply}`);
        await rememberPhotos({ slug }, [url]);
        const photoNote = (await lastUser(slug)).photoNote ?? '';
        note(`记下：${photoNote || '（没记成）'}`);
        check('记下了一句描述', photoNote.length >= 8);
        check('描述说对了（红、伞）', /红/.test(photoNote) && /伞/.test(photoNote));
        check('回复没说看不到图', !/看不到|没看到|没收到|加载不/.test(reply));
      },
    },
    {
      id: 'group',
      title: '群聊长期记忆',
      run: async ({ slug, check, note }) => {
        const other = slug === 'lu-xi' ? 'chen-ye' : 'lu-xi';
        const group = await storageRepo.createGroup({ name: '周末群', memberSlugs: [slug, other] });
        await storageRepo.saveGroupConversation(group.id, [
          ...talk('g', 3, [
            ['user', '下周六我们去莫干山露营，我负责带帐篷'],
            ['user', '我海鲜过敏，烧烤别买虾'],
          ]),
          ...smallTalk('gs', 2, 22),
        ]);
        const name = (await storageRepo.getPersona(slug))!.name;
        const ask = async (content: string) => {
          const replies = await executeGroupTurn({ groupId: group.id, userTurns: [{ content }], reactionChance: 0, shouldSkipDelays: () => true });
          await settle();
          return replies.filter((m) => m.role === 'assistant').map((m) => `${m.fromBot?.name}：${m.content}`).join(' / ');
        };
        await ask(`@${name} 晚上吃什么好`);
        const summary = (await storageRepo.getGroupMemory(group.id)).summary;
        note(`群摘要（${summary?.source ?? '无'}）：${summary?.text.replace(/\n/g, ' ') ?? ''}`);
        check('摘要是模型写的', summary?.source === 'llm');
        for (const word of ['莫干山', '帐篷']) check(`摘要里有${word}`, Boolean(summary?.text.includes(word)));
        check('摘要里有海鲜过敏', /海鲜|虾/.test(summary?.text ?? ''));
        const reply = await ask(`@${name} 下周六我负责带什么来着`);
        note(`回复：${reply}`);
        check('群里答得出带帐篷', reply.includes('帐篷'));
      },
    },
    {
      id: 'moments',
      title: '朋友圈双向互动',
      run: async ({ slug, check, note }) => {
        const { name } = (await storageRepo.getPersona(slug))!;
        await allowMoments(true);
        const post = await publishMyMoment({ content: '加班到十点，出来发现下雪了，买了个烤红薯捂手', visibleTo: [slug] }, { random: () => 0 });
        await runDueReactions(new Date(Date.now() + 3 * 86_400_000));
        const comment = (await storageRepo.getMyMoments())[0].comments[0]?.content ?? '';
        note(`评论：${comment || '（只点赞）'}`);
        check('写出了评论', Boolean(comment));
        if (comment) {
          check('不长也不带名字前缀', comment.length <= 60 && !comment.startsWith(name));
          const replied = await replyInMyMoment(post.id, slug, '分你一半，要不要');
          note(`再回：${replied?.post.comments.at(-1)?.content ?? '（没接话）'}`);
          check('接了话', Boolean(replied?.replied));
        }
        await allowMoments(false);
        const reply = await say(slug, '你看到我昨晚发的朋友圈没');
        note(`单聊：${reply}`);
        check('单聊里知道内容', /雪|红薯|加班|一半/.test(reply));
      },
    },
    {
      id: 'image',
      title: '生图与参考图',
      image: true,
      run: async ({ slug, check, note }) => {
        const persona = (await storageRepo.getPersona(slug))!;
        const make = async (referenceImageUrl?: string) => {
          const res = await generatePersonaMedia({
            caption: '街边咖啡店窗边的一杯热拿铁，午后阳光，生活随手拍',
            kind: 'photo',
            personaName: persona.name,
            baseUrl,
            imageModel,
            purpose: 'photo',
            referenceImageUrl,
          });
          note(`${referenceImageUrl ? '带参考图' : '新图'}：${res.imageUrl ?? res.errorHint ?? '失败'}，用上参考图：${Boolean(res.usedReferenceImage)}`);
          return res;
        };
        const first = await make();
        check('生成成功且存成 WebP', Boolean(first.imageUrl?.endsWith('.webp')));
        if (first.imageUrl) check('WebP 能当参考图发出去', Boolean((await make(first.imageUrl)).usedReferenceImage));
      },
    },
  ];

  const only = option('only', '').split(',').filter(Boolean);
  const unknown = only.filter((id) => !scenarios.some((s) => s.id === id));
  if (unknown.length) throw new Error(`没有这些项目：${unknown.join('、')}`);
  const chosen = scenarios.filter((s) => (only.length ? only.includes(s.id) : !s.image || flag('images')));
  if (flag('list')) {
    for (const s of scenarios) console.log(`${s.id.padEnd(10)}${s.title}${s.image ? '（要加 --images）' : ''}`);
    return;
  }

  const results: Result[] = [];
  for (const slug of slugs) {
    const persona = await storageRepo.getPersona(slug);
    if (!persona) throw new Error(`没有这个内置角色：${slug}`);
    for (const s of chosen) {
      // 每项都从空白的聊天和原始角色开始，互不影响
      await storageRepo.savePersona(structuredClone(persona));
      await storageRepo.saveConversation(slug, []);
      await storageRepo.updateMyMoments(() => []);
      const result: Result = { id: s.id, title: s.title, persona: persona.name, checks: [], notes: [], calls: [] };
      const from = calls.length;
      degraded.length = 0;
      try {
        await s.run({
          slug,
          check: (name, ok) => result.checks.push({ name, ok }),
          note: (text) => result.notes.push(text),
        });
      } catch (err) {
        result.error = err instanceof Error ? err.message : String(err);
      }
      await settle();
      result.calls = calls.slice(from);
      if (!result.calls.length) result.checks.push({ name: '真的调用了模型', ok: false });
      if (degraded.length) result.checks.push({ name: `没有离线回复或成段重复（${[...new Set(degraded)].join('；')}）`, ok: false });
      results.push(result);
      const failed = result.checks.filter((c) => !c.ok);
      console.log(`${result.error || failed.length ? '✗' : '✓'} ${persona.name} · ${s.title}：${result.checks.length - failed.length}/${result.checks.length} 项，${result.calls.length} 次调用`);
      for (const c of failed) console.log(`    没过：${c.name}`);
      for (const c of result.calls) if (!c.ok) console.log(`    调用失败：${c.status ?? '没连上'}，${(c.ms / 1000).toFixed(1)} 秒`);
      if (result.error) console.log(`    出错：${result.error}`);
      for (const n of result.notes) console.log(`    ${n.replace(/\n+/g, ' / ')}`);
      if (calls.length >= maxCalls) {
        console.log(`已到 ${maxCalls} 次调用上限，停在这里`);
        break;
      }
    }
    if (calls.length >= maxCalls) break;
  }

  const text = calls.filter((c) => c.kind === 'text');
  const avg = text.length ? Math.round(text.reduce((sum, c) => sum + c.ms, 0) / text.length) : 0;
  console.log(`\n合计 ${calls.length} 次调用（文字 ${text.length}，生图 ${calls.length - text.length}），失败 ${calls.filter((c) => !c.ok).length} 次，文字平均 ${(avg / 1000).toFixed(1)} 秒`);
  const out = option('out', '');
  if (out) writeFileSync(out, JSON.stringify({ model, results }, null, 2));
}

// 要等它跑完：vite-node 执行完文件就会关掉模块加载
await main().then(
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
);
