import { generatePersonaMedia, LOCAL_GATEWAY_BASE_URL } from '@/lib/grok/image-generator';
import { chatCompletion, parseJsonFromLlmOutput, resolveLlmConfig } from '@/lib/llm/client';
import { cleanAppearanceText } from '@/lib/persona/appearance-evolution';
import { storageRepo } from '@/lib/storage/repository';
import { PersonaRecord, RuntimeSettings } from '@/lib/storage/types';

/** 朋友圈封面优先用横幅尺寸；网关不支持时自动回退正方形 */
export const MOMENTS_COVER_SIZE = '1536x1024';
const MOMENTS_COVER_FALLBACK_SIZE = '1024x1024';

export interface MomentsCoverResult {
  coverUrl: string;
  prompt: string;
  mood?: string;
  usedModel: boolean;
  generated: boolean;
  persona?: PersonaRecord | null;
}

const SCENE_TEMPLATES: Array<{ pattern: RegExp; scene: string }> = [
  {
    pattern: /(文艺|摄影|胶片|安静|温柔|治愈|书|画|咖啡|独处)/,
    scene:
      '午后街角咖啡馆靠窗的木桌，胶片相机和半杯手冲咖啡放在手边，暖黄台灯映着爬藤绿植，人物安静地侧坐在窗边翻看刚冲洗的照片，空气里有细微的浮尘光斑',
  },
  {
    pattern: /(元气|活泼|阳光|运动|旅行|外向|开朗|自由)/,
    scene:
      '晴朗的海边步道，明亮天空与远处浅蓝海面，人物穿着轻便的浅色衣服走在风里，回头露出自然笑意，阳光通透，画面干净轻盈',
  },
  {
    pattern: /(冷静|理性|酷|极简|科技|夜|克制|独立)/,
    scene:
      '深夜城市高处的落地窗前，冷调霓虹在玻璃上映出细碎光斑，人物抱臂站在窗边侧望城市灯火，环境克制、构图利落，明暗层次干净',
  },
  {
    pattern: /(浪漫|甜|可爱|柔软|花|少女|梦幻)/,
    scene:
      '傍晚的街角花店门口，暖黄串灯刚刚亮起，浅粉晚霞落在花桶和橱窗上，人物抱着一小束花侧身站着，画面有柔和胶片颗粒与轻微逆光',
  },
  {
    pattern: /(居家|宅|懒|慢生活|做饭|猫|狗)/,
    scene:
      '周末家里的客厅一角，浅色沙发上搭着针织毯，桌上有热茶和摊开的书，窗边绿植投下斑驳影子，人物放松地坐在地毯上，阳光把屋子照得很暖',
  },
];

const DEFAULT_COVER_SCENE =
  '周末午后常去的街角小店，窗外有行道树和缓慢移动的光影，人物坐在靠窗位置自然入镜，桌边放着随身的小物件，整体是安静、有生活痕迹的真实日常';

/** 模型不可用时，按性格标签拼出一段稳定的兜底画面描述 */
export function fallbackCoverScene(persona: PersonaRecord): string {
  const haystack = [
    ...(persona.profile.personalityTags || []),
    persona.profile.basicPersonality || '',
    persona.profile.bio || '',
    persona.profile.occupation || '',
    persona.profile.appearanceAnchor || '',
    persona.personaMd?.slice(0, 240) || '',
  ].join(' ');
  const hit = SCENE_TEMPLATES.find((item) => item.pattern.test(haystack));
  return hit?.scene || DEFAULT_COVER_SCENE;
}

/** 把画面描述包装成横幅摄影指令：人物在右侧、左侧留白，给顶部标签和头像让位 */
export function buildCoverImageCaption(scene: string): string {
  const clean = cleanAppearanceText(scene).replace(/[。；;，,]+$/, '');
  return `${clean}。横幅构图：画面中有一位与角色设定一致的年轻人自然入镜，人物位于画面右侧中下部（半身或侧身），左侧保留大面积干净留白；环境与人物比例约 2:1，电影感自然光，真实摄影质感，浅景深，色调统一，无水印、无文字、无 logo`;
}

function personaCoverBrief(persona: PersonaRecord): string {
  const p = persona.profile;
  const traitLabels: string[] = [];
  const traits = persona.spec?.traits;
  if (traits) {
    if (traits.extraversion >= 0.65) traitLabels.push('外向健谈');
    else if (traits.extraversion <= 0.35) traitLabels.push('安静内敛');
    if (traits.openness >= 0.65) traitLabels.push('好奇爱探索');
    if (traits.conscientiousness >= 0.65) traitLabels.push('自律有条理');
    if (traits.agreeableness >= 0.65) traitLabels.push('温和好相处');
  }
  const values = persona.spec?.mind?.coreValues?.slice(0, 4).join('、') || '';
  return [
    `姓名：${persona.name}`,
    p.mbti ? `MBTI：${p.mbti}` : '',
    p.occupation ? `职业：${p.occupation}` : '',
    p.personalityTags?.length ? `性格标签：${p.personalityTags.join('、')}` : '',
    p.basicPersonality ? `基本性格：${p.basicPersonality}` : '',
    p.bio ? `简介：${p.bio}` : '',
    p.appearanceAnchor ? `外貌锚点：${p.appearanceAnchor}` : '',
    traitLabels.length ? `性格倾向：${traitLabels.join('、')}` : '',
    values ? `最看重的价值观：${values}` : '',
    persona.memoriesMd ? `近期生活线索：${persona.memoriesMd.slice(-220)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 让 LLM 基于人设写一段「有本人入镜」的封面画面描述；不可用时回退模板 */
export async function buildCoverSceneFromPersona(
  persona: PersonaRecord,
  settings: Partial<RuntimeSettings>
): Promise<{ scene: string; mood?: string; usedModel: boolean }> {
  const fallback = fallbackCoverScene(persona);
  const llm = resolveLlmConfig(settings);
  if (!llm.canCall) {
    return { scene: fallback, usedModel: false };
  }

  try {
    const raw = await chatCompletion(
      llm,
      [
        {
          role: 'system',
          content:
            '你是人像生活摄影指导。请根据角色资料，为 TA 的微信朋友圈设计一张「本人入镜」的横幅封面画面。只输出 JSON：{"scene":"40~90字中文画面描述，写清环境、时间、光线、人物姿态与穿着氛围、色调；不写镜头参数、不写文字水印","mood":"4~8字氛围词"}。硬性要求：场景要能一眼看出角色性格和生活状态，拒绝网红打卡模板；人物自然入镜，位于画面右侧中下部，左侧留出干净留白；真实摄影质感、自然光、生活感，不要插画、3D 或动漫；不要出现品牌 logo、文字、水印。',
        },
        {
          role: 'user',
          content: `角色资料：\n${personaCoverBrief(persona)}\n\n请为 TA 设计朋友圈封面画面。`,
        },
      ],
      { purpose: 'moments', temperature: 0.85, timeoutMs: 30000, maxTokens: 400 }
    );
    const parsed = parseJsonFromLlmOutput<{ scene?: string; mood?: string }>(raw);
    const scene = cleanAppearanceText(parsed?.scene || '');
    if (scene.length >= 12) {
      return {
        scene: scene.slice(0, 180),
        mood: cleanAppearanceText(parsed?.mood || '').slice(0, 12) || undefined,
        usedModel: true,
      };
    }
  } catch {
    // 落回模板，保证封面仍能生成
  }
  return { scene: fallback, usedModel: false };
}

const coverJobs = new Map<string, Promise<MomentsCoverResult>>();

/**
 * 生成并持久化朋友圈封面：同一角色并发请求合并为一次任务；
 * 已有封面时默认直接复用，force=true 才重新生成。
 */
export function generateMomentsCover(
  slug: string,
  options: { force?: boolean } = {}
): Promise<MomentsCoverResult> {
  const running = coverJobs.get(slug);
  if (running) return running;
  const job = runCoverGeneration(slug, Boolean(options.force)).finally(() => {
    coverJobs.delete(slug);
  });
  coverJobs.set(slug, job);
  return job;
}

async function runCoverGeneration(slug: string, force: boolean): Promise<MomentsCoverResult> {
  const [persona, settings] = await Promise.all([
    storageRepo.getPersona(slug),
    storageRepo.getSettings(),
  ]);
  if (!persona) {
    throw new Error('Persona not found');
  }

  if (!force && persona.profile.momentsCoverUrl) {
    return {
      coverUrl: persona.profile.momentsCoverUrl,
      prompt: persona.profile.momentsCoverPrompt || '',
      generated: false,
      usedModel: false,
      persona,
    };
  }

  const { scene, mood, usedModel } = await buildCoverSceneFromPersona(persona, settings);
  const caption = buildCoverImageCaption(scene);
  const baseUrl = (
    settings.llmBaseUrl ||
    process.env.LLM_BASE_URL ||
    LOCAL_GATEWAY_BASE_URL
  ).replace(/\/$/, '');
  const apiKey = settings.llmApiKey || process.env.LLM_API_KEY || '';
  const imageModel = settings.imageModel || process.env.IMAGE_MODEL || 'gpt-image-2.6';

  const baseParams = {
    purpose: 'moments' as const,
    kind: 'photo' as const,
    caption,
    personaName: persona.name,
    personaStyle: persona.profile.personalityTags.slice(0, 3).join(', '),
    appearanceAnchor: persona.profile.appearanceAnchor,
    referenceImageUrl: persona.profile.referenceImageUrl,
    baseUrl,
    apiKey,
    imageModel,
    filePrefix: 'cover',
  };

  let mediaRes = await generatePersonaMedia({ ...baseParams, size: MOMENTS_COVER_SIZE });
  if (!mediaRes.imageUrl) {
    // 部分网关不支持 1536x1024 横幅，自动回退正方形再试一次
    mediaRes = await generatePersonaMedia({ ...baseParams, size: MOMENTS_COVER_FALLBACK_SIZE });
  }
  const coverUrl = mediaRes.imageUrl;
  if (!coverUrl) {
    // 生图层的兜底文案是给聊天里的照片卡写的，封面这里换成更贴切的提示
    const hint = (mediaRes.errorHint || '').replace(/，?已(?:展示|保留)[^。]*$/, '').trim();
    throw new Error(`封面图生成失败：${hint || '请检查生图网关配置后重试'}`);
  }

  const now = new Date().toISOString();
  const updated = await storageRepo.updatePersona(slug, (current) => ({
    ...current,
    profile: {
      ...current.profile,
      momentsCoverUrl: coverUrl,
      momentsCoverPrompt: caption,
      momentsCoverAt: now,
    },
    updatedAt: now,
  }));

  return {
    coverUrl,
    prompt: caption,
    mood,
    usedModel,
    generated: true,
    persona: updated,
  };
}
