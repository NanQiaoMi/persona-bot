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

const DEFAULT_MIN_SCORE = 60;

interface CliArgs {
  offline: boolean;
  filePath?: string;
  target?: string;
  self?: string;
  limit: number;
  writeBaseline: boolean;
  minScore: number;
}

function parseCliArgs(argv: string[]): CliArgs {
  let offline = false;
  let filePath: string | undefined;
  let target: string | undefined;
  let self: string | undefined;
  let limit = 20;
  let writeBaseline = false;
  let minScore = DEFAULT_MIN_SCORE;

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
    }
  }
  return { offline, filePath, target, self, limit, writeBaseline, minScore };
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
      { parseStructuredModelOutput, synthesizePersonaAwareFallback },
      { chatCompletion, resolveLlmConfig },
      { buildFewShotDirective, selectDynamicFewShots },
      { buildMindCognitiveDirective, resolvePersonaMind },
      { buildTraitsBehaviorDirective },
      { buildRelationStageDirective },
      { PromptAssembler },
      { storageRepo },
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
    ]);

    if (args.offline) {
      await storageRepo.saveSettings({
        llmBaseUrl: 'https://offline.invalid',
        llmApiKey: '',
      });
    }

    const rawText = args.filePath
      ? await fs.readFile(path.resolve(args.filePath), 'utf8')
      : generateSyntheticChat();
    const sourceLabel = args.filePath ? 'local-file' : 'synthetic-fixture';

    const parsed = parseChatLog(rawText, {
      filename: args.filePath ? path.basename(args.filePath) : undefined,
    });
    if (parsed.messages.length === 0) {
      throw new Error('没有解析出任何聊天记录，无法运行还原度评测');
    }

    const defaultTarget = args.target || (args.filePath ? parsed.participants[0]?.name || 'TA' : '阿紫');
    const defaultSelf = args.self ?? (args.filePath ? parsed.participants[1]?.name : '小明');

    const split = splitChatLogForHoldout(parsed.messages, {
      targetName: defaultTarget,
      selfName: defaultSelf,
      holdoutRatio: 0.1,
      maxQuestions: args.limit,
    });
    if (split.questions.length === 0) {
      throw new Error('后 10% 留出区间内没有可用的真实对话对作为考题');
    }

    const distilled = await distillPersona({
      name: split.resolvedTarget,
      targetSpeaker: split.resolvedTarget,
      selfName: split.resolvedSelf || undefined,
      chatLogText: split.trainText,
      ensureUniqueSlug: true,
    });

    const settings = await storageRepo.getSettings().catch(() => ({}));
    const llm = resolveLlmConfig(settings);
    const useLive = !args.offline && llm.canCall;
    const persona = distilled.persona;
    const assembler = new PromptAssembler();
    const mind = resolvePersonaMind(persona);

    const evalPairs: FidelityEvalPair[] = [];
    for (const q of split.questions) {
      let rawReply = '';
      if (useLive) {
        const fewShots = selectDynamicFewShots({
          personaMd: persona.personaMd,
          spec: persona.spec,
          userMessage: q.user,
          sulkingLevel: 0,
          maxExamples: 3,
        });
        const systemPrompt = assembler.assembleFromRecord(persona, {
          mode: persona.defaultMode || 'authentic',
          thinkMode: false,
          lastUserMessage: q.user,
          sulkingLevel: 0,
          mindDirective: buildMindCognitiveDirective(mind, persona.spec?.temperament),
          traitsDirective: persona.spec?.traits ? buildTraitsBehaviorDirective(persona.spec.traits) : '',
          fewShotDirective: buildFewShotDirective(fewShots),
          relationStageDirective: buildRelationStageDirective(persona.intimacy),
        });
        rawReply = await chatCompletion(
          llm,
          [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: q.user },
          ],
          { temperature: 0.7, timeoutMs: 45000 }
        );
      } else {
        rawReply = synthesizePersonaAwareFallback(
          persona,
          q.user,
          persona.defaultMode || 'authentic',
          null,
          false,
          false,
          1
        );
      }

      const structured = parseStructuredModelOutput(rawReply, '');
      const bubbles =
        structured.bursts.length > 0
          ? structured.bursts
          : [structured.cleanReply || rawReply];
      evalPairs.push({
        generated: bubbles,
        reference: q.referenceReply,
      });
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

main().catch((err) => {
  console.error('Distill fidelity eval failed:', err);
  process.exitCode = 1;
});
