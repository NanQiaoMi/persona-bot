# PersonaBot v2.0 (Grok Edition) 系统架构设计

## 1. 架构总览

PersonaBot v2.0 采用**纯 TypeScript 全栈内聚架构**，分为四层：

1. **表现层（Grok 沉浸式三栏工作台）**：
   - 左栏：角色切换列表（内置 Grok 标杆角色 + 用户蒸馏专属角色）、主题切换、设置入口。
   - 中栏：SSE 多阶段流式对话舞台，消息上方展示可折叠的「🌐 联网冲浪轨迹 + 💭 内心潜台词」，底部提供 Grok 胶囊控制栏（Think / DeepSearch / 人格模式 / 传图 / 语音）。
   - 右栏：角色状态舱（PAD 三维情绪雷达、4 档关系阶段、7 维性格与脾气调音台 `PersonaTuningPanel`、「今日心境」生活板与「TA 眼中的你」编辑、五层性格 `persona.md`、共同记忆 `memories.md`、纠偏记录）。
2. **大脑编排层（Grok Brain & Emotion Engine）**：
   - `DeepSearch`：免 Key 实时网页/百科检索 + Tavily/Serper 双擎切换。
   - `Persona Modes`：支持 `authentic`（原味复刻）、`fun`（Grok 毒舌 Fun）、`companion`（高共情伴侣）、`analytical`（冷静智囊）4 档尺度。
   - `Emotion Engine`：PAD 三维情感状态机 + 时间差自然衰减 + 主动破冰生成。
   - `Stream Orchestrator`：通过 SSE (`text/event-stream`) 依次流式输出 `search` -> `thought` -> `emotion` -> `reply` -> `done`。
3. **蒸馏与解析层（Pure-TS Distiller, Parsers & Corpus Engine）**：
   - 彻底移除旧版脆弱的 Python 子进程调用，用纯 TS 实现 9 种格式聊天记录自动识别与解析（`src/lib/parsers/`：微信留痕/WeChatMsg TXT/CSV、微信单行 TXT、QQ TXT、iMessage TXT、Telegram JSON、通用 JSON、HTML、纯文本「昵称: 内容」）。
   - **灵魂蒸馏 2.0 数据流**：规则先将原始聊天记录压缩为本地专属语料包（`exes/{slug}/corpus.json`，含时间分段采样原话、相对词频口头禅、真实「你说 → TA 回」对话对与称呼统计）；共同记忆采用按时间切块的 map-reduce 抽取并标注出处（无模型时走客观统计兜底）；`/api/persona/distill/stream` 以 SSE 实时推送进度并支持随时中止。
   - **增量追加与评测**：`/api/personas/[slug]/corpus` 支持先建自动快照再按时间+内容去重合并，仅对新增对话跑记忆 `map`、不重写人设主体且严格受 `baselineTraits ± 0.20` 护栏约束，并可随时一键删除本机 `corpus.json`；`eval/distill-fidelity.ts`（90% 蒸馏 / 10% 真实考题）与 `eval/persona-live-eval.ts` 提供纯规则还原度与 15 场景灵魂对抗评测。
   - `PersonaSpec` v2 在兼容 v1 Markdown 的基础上补充 `mind`（思维风格、防御机制、分歧态度、口是心非度、动态 Few-Shot 池）、`temperament`（脾气原型、烈度档位、雷区与哄法）、`baselineTraits` 初始锚点、`dailyRhythmOverride`（专属作息词表覆盖）、`peerRelations`（群聊熟人关系）与按角色隔离的 `userImpression`（「TA 眼中的你」）；`PUT /api/personas/[slug]` 使用 `mergePersonaSpecPatch` 安全深合并避免覆盖已学习数据。
4. **统一存储仓储层（Unified Storage Repository）**：
   - 以本地结构化文件库（`exes/{slug}/` + `.data/settings.json`）为默认零配置后端，自动初始化 4 款标杆角色并向下兼容已有 `exes/` 数据；当环境变量配置 `MONGODB_URI` 时自动无缝适配 MongoDB。

## 2. 模块边界与数据流

```text
[聊天记录导入 / 增量补充]
   ├── POST /api/persona/parse ──► src/lib/parsers (9 格式识别 + 参与者统计，不落盘)
   ├── POST /api/persona/distill/stream (SSE) ──► corpus/build + map-reduce 记忆抽取 ──► exes/{slug}/ + corpus.json
   └── POST /api/personas/[slug]/corpus (SSE) ──► 自动建快照 ──► corpus/append 去重合并 + 增量记忆 ──► 可随时回滚或 DELETE

[用户输入 + 胶囊开关 + 可选图片]
        │
        ▼
/api/chat/stream (SSE)
   ├── 1. Storage Repository 加载角色档案、记忆、历史、PAD 情绪
   ├── 2. (可选) DeepSearch 检索实时资讯 -> 推送 event: search
   ├── 3. PromptAssembler 组装五层人格 + 模式 + 情绪 + 时间 + 联网摘要
   ├── 4. StreamOrchestrator 流式输出 -> event: thought -> event: emotion -> event: reply
   └── 5. Storage Repository 持久化最新会话、情绪与记忆更新
```

## 3. 扩展点设计
- **模型接入**：通过兼容 OpenAI Chat Completions 协议（`baseUrl` + `apiKey` + `model`），原生支持 xAI Grok、DeepSeek、OpenAI 及本地 Ollama。
- **搜索源**：通过统一 `SearchProvider` 接口扩展新的搜索后端。
- **多模态**：消息结构体保留 `attachments` 与 `mediaCards` 扩展字段，方便二期无缝接入云端生图或高拟真 TTS 接口。
