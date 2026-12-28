import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseChatLog } from '@/lib/parsers';
import {
  formatFidelityBaselineMarkdown,
  scoreFidelityAgainstReference,
  splitChatLogForHoldout,
  type FidelityEvalPair,
} from '@/lib/persona/eval/distill-fidelity';
import { generateSyntheticChat } from '../tests/fixtures/synthetic-chat';
import { generateReservedChat } from '../tests/fixtures/synthetic-chat-reserved';

/** 两位说话方式相反的合成人物：只对其中一位有效的改动不算进步 */
const FIXTURES = {
  chatty: { label: 'synthetic-fixture', target: '阿紫', self: '小明', build: () => generateSyntheticChat() },
  reserved: { label: 'synthetic-reserved', target: '老周', self: '小林', build: () => generateReservedChat() },
} as const;
type FixtureName = keyof typeof FIXTURES;

const DEFAULT_MIN_SCORE = 80;

interface CliArgs {
  offline: boolean;
  filePath?: string;
  target?: string;
  self?: string;
  limit: number;
  writeBaseline: boolean;
  minScore: number;
  fixture: FixtureName;
  /** 同一个蒸馏结果重复作答几遍取平均，抵消模型随机性 */
  repeat: number;
  concurrency: number;
  /** 把考题与逐条回复写到这个文件，仅限合成语料 */
  dumpPath?: string;
  /** 复用已保存的蒸馏结果：只比较聊天环节的改动时不必重新蒸馏 */
  personaCache?: string;
}

function parseCliArgs(argv: string[]): CliArgs {
  let offline = false;
  let filePath: string | undefined;
  let target: string | undefined;
  let self: string | undefined;
  let limit = 20;
  let writeBaseline = false;
  let minScore = DEFAULT_MIN_SCORE;
  let fixture: FixtureName = 'chatty';
  let repeat = 1;
  let concurrency = 3;
  let dumpPath: string | undefined;
  let personaCache: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--offline') {
      offline = true;
    } else if (arg === '--write-baseline') {
      writeBaseline = true;
    } else if (arg === '--file' && argv[i + 1]) {
      filePath = argv[i + 1];
      i += 1;
    } else if (arg === '--target' && argv[i + 1]) {
      target = argv[i + 1];
      i += 1;
    } else if (arg === '--self' && argv[i + 1]) {
      self = argv[i + 1];
      i += 1;
    } else if (arg === '--limit' && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n > 0) limit = Math.floor(n);
      i += 1;
    } else if (arg === '--min-score' && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n >= 0) minScore = n;
      i += 1;
    } else if (arg === '--fixture' && argv[i + 1]) {
      const name = argv[i + 1];
      if (name !== 'chatty' && name !== 'reserved') throw new Error(`未知的合成语料：${name}`);
      fixture = name;
      i += 1;
    } else if (arg === '--repeat' && argv[i + 1]) {
      repeat = Math.max(1, Math.min(10, Math.floor(Number(argv[i + 1])) || 1));
      i += 1;
    } else if (arg === '--concurrency' && argv[i + 1]) {
      concurrency = Math.max(1, Math.min(8, Math.floor(Number(argv[i + 1])) || 1));
      i += 1;
    } else if (arg === '--dump' && argv[i + 1]) {
      dumpPath = argv[i + 1];
      i += 1;
    } else if (arg === '--persona-cache' && argv[i + 1]) {
      personaCache = argv[i + 1];
      i += 1;
    }
  }
  if (filePath && (dumpPath || personaCache)) {
    throw new Error('--file 使用的是真实记录，不允许 --dump / --persona-cache 把内容写到磁盘');
  }
  return {
    offline, filePath, target, self, limit, writeBaseline, minScore,
    fixture, repeat, concurrency, dumpPath, personaCache,
  };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'personabot-fidelity-'));
  const prevRoot = process.env.PERSONABOT_DATA_ROOT;
  const prevApiKey = process.env.LLM_API_KEY;
  const prevBaseUrl = process.env.LLM_BASE_URL;

  try {
    // 必须在导入 repository / distiller 之前设置隔离目录，绝不读写真实 exes/ 或 .data/
    process.env.PERSONABOT_DATA_ROOT = tempRoot;
    if (args.offline) {
      delete process.env.LLM_API_KEY;
      process.env.LLM_BASE_URL = 'https://offline.invalid';
    }

    const [
      { distillPersona },
      {
        parseStructuredModelOutput,
        sanitizeGatewayRefusalLeaks,
        splitIntoNaturalMessages,
        synthesizePersonaAwareFallback,
      },
      { chatCompletion, resolveLlmConfig },
      { buildFewShotDirective, selectDynamicFewShots },
      { buildMindCognitiveDirective, resolvePersonaMind },
      { buildTraitsBehaviorDirective },
      { buildRelationStageDirective },
      { PromptAssembler },
      { storageRepo },
      { blendStyle },
      { fingerprintFromPersonaMd },
      { analyzeUserChatStyle, polishYoungAdultBursts },
    ] = await Promise.all([
      import('@/lib/persona/distiller'),
      import('@/lib/grok/stream-orchestrator'),
      import('@/lib/llm/client'),
      import('@/lib/persona/few-shot'),
      import('@/lib/persona/mind'),
      import('@/lib/persona/traits'),
      import('@/lib/emotion/relation-stage'),
      import('@/lib/prompt-assembler'),
      import('@/lib/storage/repository'),
      import('@/lib/persona/style-blend'),
      import('@/lib/persona/fingerprint'),
      import('@/lib/persona/style-loop'),
    ]);

    if (args.offline) {
      await storageRepo.saveSettings({
        llmBaseUrl: 'https://offline.invalid',
        llmApiKey: '',
      });
    }

    const rawText = args.filePath
      ? await fs.readFile(path.resolve(args.filePath), 'utf8')
      : FIXTURES[args.fixture].build();
    const sourceLabel = args.filePath ? 'local-file' : FIXTURES[args.fixture].label;

    const parsed = parseChatLog(rawText, {
      filename: args.filePath ? path.basename(args.filePath) : undefined,
    });
    if (parsed.messages.length === 0) {
      throw new Error('没有解析出任何聊天记录，无法运行还原度评测');
    }

    const defaultTarget = args.target || (args.filePath ? parsed.participants[0]?.name || 'TA' : FIXTURES[args.fixture].target);
    const defaultSelf = args.self ?? (args.filePath ? parsed.participants[1]?.name : FIXTURES[args.fixture].self);

    const split = splitChatLogForHoldout(parsed.messages, {
      targetName: defaultTarget,
      selfName: defaultSelf,
      holdoutRatio: 0.1,
      maxQuestions: args.limit,
    });
    if (split.questions.length === 0) {
      throw new Error('后 10% 留出区间内没有可用的真实对话对作为考题');
    }

    const cached = args.personaCache
      ? await fs.readFile(args.personaCache, 'utf8').catch(() => null)
      : null;
    const distilled: Awaited<ReturnType<typeof distillPersona>> = cached
      ? JSON.parse(cached)
      : await distillPersona({
      name: split.resolvedTarget,
      targetSpeaker: split.resolvedTarget,
      selfName: split.resolvedSelf || undefined,
      chatLogText: split.trainText,
      ensureUniqueSlug: true,
    });
    if (args.personaCache && !cached) {
      await fs.writeFile(args.personaCache, JSON.stringify(distilled), 'utf8');
    }

    const settings = await storageRepo.getSettings().catch(() => ({}));
    const llm = resolveLlmConfig(settings);
    const useLive = !args.offline && llm.canCall;
    const persona = distilled.persona;
    const assembler = new PromptAssembler();
    const mind = resolvePersonaMind(persona);

    const mode = persona.defaultMode || 'authentic';
    /** 与 executeGrokChatTurn 用同一套提示词、温度和后处理；不直接调用它，是因为它会改写情绪与记忆 */
    const askLive = async (user: string, attemptId: string): Promise<string[]> => {
      const userMessages = [{ role: 'user' as const, content: user }];
      const blendedStyle = blendStyle(
        persona.spec?.fingerprint ?? fingerprintFromPersonaMd(persona.personaMd),
        [user],
        mode
      );
      const userStyleProfile = analyzeUserChatStyle(userMessages);
      const systemPrompt = assembler.assembleFromRecord(persona, {
        mode,
        thinkMode: true,
        lastUserMessage: user,
        sulkingLevel: 0,
        userStyleProfile,
        blendedStyle,
        mindDirective: buildMindCognitiveDirective(mind, persona.spec?.temperament),
        traitsDirective: persona.spec?.traits ? buildTraitsBehaviorDirective(persona.spec.traits) : '',
        fewShotDirective: buildFewShotDirective(
          selectDynamicFewShots({
            personaMd: persona.personaMd,
            spec: persona.spec,
            userMessage: user,
            sulkingLevel: 0,
          })
        ),
        relationStageDirective: buildRelationStageDirective(persona.intimacy),
      });
      const raw = await chatCompletion(
        llm,
        // 本地网关会缓存完全相同的请求；不加编号的话，重复作答拿到的是同一条旧回复
        [{ role: 'system', content: `${systemPrompt}\n\n（会话编号 ${attemptId}，与聊天内容无关）` }, ...userMessages],
        { purpose: 'test', temperature: mode === 'fun' ? 0.9 : mode === 'analytical' ? 0.5 : 0.78, timeoutMs: 60000 }
      );
      const parsedReply = parseStructuredModelOutput(raw, '');
      if (parsedReply.bursts.length === 0) throw new Error('模型没有返回正文');
      return splitIntoNaturalMessages(
        polishYoungAdultBursts(
          sanitizeGatewayRefusalLeaks(parsedReply.bursts),
          userStyleProfile,
          blendedStyle.anchored
            ? {
                maxEmoji: blendedStyle.emojiBudget,
                allowedEmojis: blendedStyle.allowedEmojis,
                usesTrailingPeriod: blendedStyle.usesTrailingPeriod,
              }
            : {}
        ),
        4,
        { splitLines: blendedStyle.splitLines }
      );
    };
    const askOffline = (user: string): string[] => {
      const raw = synthesizePersonaAwareFallback(persona, user, mode, null, false, false, 1);
      const parsedReply = parseStructuredModelOutput(raw, '');
      return parsedReply.bursts.length > 0 ? parsedReply.bursts : [parsedReply.cleanReply || raw];
    };

    const runId = Date.now().toString(36);
    const jobs = Array.from({ length: useLive ? args.repeat : 1 }, () => split.questions).flat();
    const answers: Array<FidelityEvalPair | null> = jobs.map(() => null);
    let failures = 0;
    let nextJob = 0;
    const worker = async () => {
      while (nextJob < jobs.length) {
        const index = nextJob;
        nextJob += 1;
        const q = jobs[index];
        try {
          const generated = useLive
            ? await askLive(q.user, `${runId}-${index}a`).catch(() => askLive(q.user, `${runId}-${index}b`))
            : askOffline(q.user);
          answers[index] = { generated, reference: q.referenceReply };
        } catch (err) {
          failures += 1;
          console.warn(`⚠️  第 ${index + 1} 题作答失败：${err instanceof Error ? err.message : err}`);
        }
      }
    };
    await Promise.all(Array.from({ length: args.concurrency }, worker));
    const evalPairs = answers.filter((pair): pair is FidelityEvalPair => pair !== null);
    if (failures > jobs.length * 0.1) {
      throw new Error(`${jobs.length} 题里有 ${failures} 题作答失败，本次分数不可信`);
    }
    if (args.dumpPath) {
      const dump = answers.map((pair, index) => ({ user: jobs[index].user, ...pair }));
      await fs.writeFile(args.dumpPath, JSON.stringify(dump, null, 1), 'utf8');
    }

    const catchphrases = [
      ...(distilled.chatStats?.topCatchphrases || []),
      ...(persona.spec?.fingerprint?.catchphrases || []),
    ];
    const report = scoreFidelityAgainstReference(evalPairs, {
      catchphrases,
      mode: useLive ? 'live' : 'offline',
      sourceLabel,
    });

    console.log(
      `\n🎯 蒸馏还原度评测 (${report.mode} · ${report.sourceLabel} · 训练 ${split.trainCount} 条 / 考题 ${report.questionCount} 道)`
    );
    console.table({
      total: report.total,
      ...report.subscores,
    });
    console.table({
      avgGenLen: report.stats.avgGenLen,
      avgRefLen: report.stats.avgRefLen,
      avgGenBubbles: report.stats.avgGenBubbles,
      avgRefBubbles: report.stats.avgRefBubbles,
      genCatchphraseRate: report.stats.genCatchphraseRate,
      refCatchphraseRate: report.stats.refCatchphraseRate,
      aiClicheHits: report.stats.aiClicheHits,
      oocHits: report.stats.oocHits,
    });

    if (args.writeBaseline) {
      if (args.filePath) {
        console.log('⚠️  --file 模式下不写入基线文件，结果仅打印到终端。');
      } else {
        const baselinePath = path.resolve(process.cwd(), 'docs/distill-fidelity-baseline.md');
        const markdown = formatFidelityBaselineMarkdown(report);
        await fs.writeFile(baselinePath, markdown, 'utf8');
        console.log(`✅ 已更新基线报告：${baselinePath}`);
      }
    }

    if (report.total < args.minScore) {
      console.error(
        `❌ 蒸馏还原度评测未达标：当前总分 ${report.total} 低于最低阈值 ${args.minScore}（可通过 --min-score 调整阈值）`
      );
      process.exitCode = 1;
    } else {
      console.log(`✅ 蒸馏还原度评测达标：总分 ${report.total} >= 最低阈值 ${args.minScore}`);
    }
  } finally {
    if (prevRoot === undefined) delete process.env.PERSONABOT_DATA_ROOT;
    else process.env.PERSONABOT_DATA_ROOT = prevRoot;

    if (prevApiKey === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = prevApiKey;

    if (prevBaseUrl === undefined) delete process.env.LLM_BASE_URL;
    else process.env.LLM_BASE_URL = prevBaseUrl;

    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

// 要等它跑完：vite-node 执行完文件就会关掉模块加载
await main().catch((err) => {
  console.error('Distill fidelity eval failed:', err);
  process.exitCode = 1;
});
