# 灵魂蒸馏 2.0 开发计划（2026-12-03）

> 给执行 agent：本文件是唯一需求来源。按 PR 顺序做，每个 PR 从**最新 `origin/master`** 切分支、本地四项检查全绿后 `gh pr create`，**不要合并**，合并由用户确认。做完一个 PR 在文末「进度」里打勾并写 PR 链接。
> 先读：`AGENTS.md`（Next 16 异步 params、禁止 Python、零配置兜底、不提交密钥）、`node_modules/next/dist/docs/` 里与 Route Handler / 流式响应相关的章节。

---

## 0. 为什么做这个

项目定位第一句是「**用真实聊天记录蒸馏出人物灵魂（五层人格 + 共同记忆）**」。对话、情绪、群聊、主动消息、生图这几年迭代得很完整（715 个测试全绿），但**导入聊天记录 → 蒸馏**这条主线几乎没动过，实际效果和承诺差距最大：

| 承诺 | 现状（代码位置） |
|---|---|
| 支持微信 TXT/HTML/JSON、iMessage、通用文本 | 只有一个正则：`时间 昵称: 内容` 单行格式（`src/lib/parsers/wechat.ts`）。主流导出工具（WeChatMsg/留痕、QQ、iMessage-exporter、Telegram）的「抬头一行 + 内容另起一行」、CSV、JSON 全部解析为 0 条，然后掉进 `distiller.ts:98` 的「昵称: 内容」兜底，时间全是 `new Date()` |
| 从记录里蒸馏性格 | LLM 只看到**前 8 句原话** + 6 个「口头禅」（`distiller.ts:146` `slice(0, 8)`）。口头禅是把每句按标点切成 2–8 字片段计数，会把「好的」「我觉得」之类当口头禅 |
| 从记录里蒸馏共同记忆 | 记忆分析的输入里**没有任何对话内容**，只有画像和那 8 句话 → 共同记忆基本是模型编的 |
| 风格指纹 | 只用最后 400 句（`targetLines.slice(-400)`） |
| 示范对话（few-shot） | 由模型虚构，没用真实的「你说一句 → TA 回一句」 |
| 选择谁是 TA | 用户手填昵称（默认取文件名），填错一个字就整份记录识别为 0 条目标发言，且无任何提示 |
| 「流式蒸馏」 | `/api/persona/pipeline-v3` 是一次性 JSON 请求，5~6 次串行 LLM 调用（每次最长 60s），前端只有转圈，没有进度、不能取消 |
| 给已有角色补充聊天记录 | `/api/persona/merge` 只是把文字追加到 Markdown 末尾；`/api/personas/[slug]/parse` 依赖 MongoDB + 登录，零配置下不可用 |

外加一批遗留：根目录 README 描述的是旧版（Mongo 必填、Docker、旧 API），`src/components/` 下有多个旧版组件疑似已无引用。

**本计划目标**：用户丢进一份真实导出的聊天记录，能自动认出格式和双方、挑对人、看到蒸馏进度，得到的角色**说话像 TA、记得你们真实发生过的事**；以后还能继续追加记录。

## 1. 范围

**做**：解析器、语料采样与蒸馏管线、蒸馏进度流与导入向导、增量追加、规则化的还原度评测、遗留清理与文档。
**不做**：成人模式（用户已暂缓）、图片/语音消息内容识别（只计数、标类型）、登录鉴权/邀请码体系改造、MongoDB 适配层改造。
**顺带做**：默认网关端口 18630 → 8000（PR-0，见 9.1）。

## 2. PR 拆分与依赖

```
PR-0 默认网关 8000（独立，最先做，小）
PR-1 解析器 ──► PR-2 蒸馏吃真语料 ──► PR-3 进度流 + 导入向导 ──► PR-4 增量追加
                     └──────────────► PR-5 还原度评测（可与 PR-3 并行）
PR-6 遗留清理与文档（独立，最后做，避免和 PR-3 改同一批组件冲突）
```

全部属于全局规则里的 **B 类独立改动**（PR-2 改变了持久化结构，PR-6 删文件），每个都单独分支 + PR + 跟 CI。

| PR | 分支 | 规模 |
|---|---|---|
| PR-0 | `chore/default-gateway-8000` | S |
| PR-1 | `feat/chat-import-parsers` | M |
| PR-2 | `feat/distill-real-corpus` | L |
| PR-3 | `feat/distill-progress-wizard` | M |
| PR-4 | `feat/append-chatlog` | M |
| PR-5 | `feat/distill-fidelity-eval` | S |
| PR-6 | `chore/legacy-cleanup-docs` | S |

---

## 3. PR-1 `feat/chat-import-parsers` — 多格式解析 + 自动识别 + 说话人统计

### 3.1 新文件结构
```
src/lib/parsers/
  types.ts          # 扩展：ParsedMessage 增加 isSystem、raw?；ChatFormat 联合类型
  detect.ts         # detectFormat(text, filename?) → { format, confidence, reason }
  normalize.ts      # 去 BOM、统一换行、全角冒号、去零宽字符；系统消息与噪声识别
  formats/
    wechat-inline.ts     # 现有：2024-01-01 12:00(:00) 昵称: 内容
    wechat-block.ts      # 抬头一行「2024-01-01 12:00:00 昵称」或「昵称 2024-01-01 12:00:00」，下一行起为内容（WeChatMsg/留痕 TXT）
    wechat-csv.ts        # WeChatMsg CSV：列含 IsSender / StrContent / StrTime / NickName（或 Sender）/ Type；表头大小写不敏感，按列名找列
    qq-txt.ts            # QQ 导出：「2024-01-01 12:00:00 昵称(123456)」或「昵称<xx@qq.com>」抬头 + 内容行
    imessage-txt.ts      # imessage-exporter TXT：「Jan 01, 2024 12:00:00 PM」一行、发送人一行、内容若干行，空行分隔
    telegram-json.ts     # Telegram result.json：messages[].from / date / text（text 可能是字符串或片段数组，要拼接）
    generic-json.ts      # 数组或 {messages:[]}；字段名自适应：sender|from|name|nickname|talker, content|text|message|msg, time|timestamp|date|createTime（秒/毫秒/字符串都要认）
    html.ts              # 去标签后交给 wechat-block / wechat-inline 再试；纯 TS，不引入 DOM 库
    loose-colon.ts       # 兜底：「昵称: 内容」无时间
  index.ts          # parseChatLog(text, opts) 统一入口；替代 factory.ts（factory.ts 保留为薄封装或删除，看引用）
  summarize.ts      # summarizeParticipants(messages) → [{ name, count, textCount, firstAt, lastAt, samples: string[3] }]
```

### 3.2 统一入口签名
```ts
export interface ParseChatLogOptions { filename?: string; forceFormat?: ChatFormat; }
export interface ParseChatLogResult {
  format: ChatFormat;            // 'wechat-inline' | 'wechat-block' | ... | 'unknown'
  confidence: number;            // 0~1
  messages: ParsedMessage[];     // 按时间升序；isFromTarget 此时一律 false，由调用方按选中的人填
  participants: ParticipantSummary[]; // 按发言数降序
  dateRange: { start: string | null; end: string | null }; // ISO；无时间的格式为 null
  warnings: string[];            // 如「有 37 行无法识别已跳过」「未找到时间，按导入顺序排列」
}
export function parseChatLog(text: string, opts?: ParseChatLogOptions): ParseChatLogResult;
```
- 识别策略：每个格式实现 `sniff(sample: string): number`（取前 200 行打分），取最高分；分数 < 0.3 时用 `loose-colon`，仍为 0 条则 `format: 'unknown'` 并在 warnings 里给出「请确认导出格式」的中文提示。
- 系统消息（撤回、拍一拍、加入群聊、「以下为新消息」、红包/转账提示等）标 `isSystem: true`，统计和蒸馏都排除。
- 消息类型沿用现有 `detectMessageType`，并增加 CSV `Type` 列（1 文本、3 图片、34 语音、43 视频、47 表情、49 链接/文件）映射。
- 时间解析失败的消息保留，`timestamp` 置为前一条的时间（不要用 `new Date()`）。
- 性能：10 万行 / 10MB 文本 1 秒内解析完（测试里造一份合成大文件断言 < 2s）。

### 3.3 API
改造 `POST /api/persona/parse`（目前已无人调用，可直接改协议）：
- 接受 `multipart/form-data`（字段 `file`）或 JSON `{ text, filename }`。上限 20MB，超出返回 413 + 中文提示。
- 返回 `{ success, format, confidence, participants, dateRange, warnings, totalCount, preview: 前 30 条 }`。**不落盘**，纯解析。
- 无 Mongo、无登录可用。

### 3.4 迁移
- `distiller.ts` 的 `analyzeChatLogCorpus` 改为调用 `parseChatLog`，删掉其中的手写兜底（此 PR 只换解析来源，采样逻辑留给 PR-2）。
- `/api/personas/[slug]/parse`（Mongo 版）此 PR 不动，PR-4 替换。

### 3.5 测试（`tests/chat-import-parsers.test.ts` + `tests/fixtures/chatlogs/`）
- 每种格式至少一个**合成**样例文件（人名用「小明/阿紫」之类，**严禁放真实聊天记录**），断言格式识别、条数、参与者、时间、多行消息合并、系统消息被排除。
- 混合编码边界：BOM、`\r\n`、全角冒号、昵称里带冒号或空格、内容里出现时间字符串。
- `unknown` 格式给出 warnings 而非抛错。
- 大文件性能用例。

### 3.6 验收
- 上面每种 fixture 都能被正确识别；`npm run lint / typecheck / test / build` 全绿。
- PR 描述里贴一张表：格式 → 样例条数 → 识别结果。

---

## 4. PR-2 `feat/distill-real-corpus` — 蒸馏真正吃语料

核心思想：**规则先把整份记录压成一份有代表性的「语料包」，再让模型分段读真实对话**；离线（无模型）时语料包本身也能产出像样的结果。

### 4.1 新模块
```
src/lib/persona/corpus/
  build.ts        # buildCorpus(messages, { targetName, selfName }) → PersonaCorpus
  sample.ts       # 代表性采样
  catchphrase.ts  # 口头禅提取
  pairs.ts        # 真实「你说 → TA 回」对
  chunks.ts       # 记忆抽取用的时间分段
  store.ts        # 读写 exes/{slug}/corpus.json
```

### 4.2 `PersonaCorpus` 结构（持久化到 `exes/{slug}/corpus.json`，已被 .gitignore 覆盖，**只存本地，不上传任何地方**）
```ts
interface PersonaCorpus {
  version: 1;
  source: { format: ChatFormat; importedAt: string; filenames: string[] };
  targetName: string; selfName: string | null;
  stats: { total: number; targetText: number; selfText: number; dateRange: {...}; activeHours: number[24]; avgLen: number; };
  targetLines: Array<{ t: string; text: string }>;          // TA 的全部文本发言（上限 20000 条，超出按时间均匀抽样）
  pairs: Array<{ t: string; user: string; reply: string[]; scene: FewShotScene }>; // 上限 300 对
  catchphrases: Array<{ phrase: string; count: number }>;  // 上限 20
  nicknamesForSelf: string[];                                // TA 怎么称呼你（如「宝」「笨蛋」「老王」）
}
```

### 4.3 关键算法要求
1. **代表性采样 `sample.ts`**：把 TA 的发言按时间切成 N 段均匀抽取，每段内按「长度分布 + 场景关键词（安慰/吵架/调侃/日常/分歧，复用 `few-shot.ts` 的 `classifyMessageScene`）」分层；结果去重（`repetition-guard` 或简单的规范化去重）。给模型的「原话摘录」从 8 句提升到预算内约 60–80 句（以字符预算 ~4000 字控制，不以句数）。
2. **口头禅 `catchphrase.ts`**：2–4 字 n-gram，要求在 TA 发言里出现 ≥ 5 次且**相对「你」的发言频率显著更高**（TA 频率 / 你的频率 ≥ 2，你的发言太少时退化为通用停用词表过滤）；内置一份中文高频停用词（的了是我你在有就不也都这那好的可以我觉得…）。整句高频（如「哈哈哈哈」「ok」）单独统计。笑声归一（哈哈/哈哈哈哈视为同一形态，但记录 TA 惯用长度）。
3. **真实对话对 `pairs.ts`**：「你」的一条或连续几条 → 紧接着 TA 的连续几条（连发保留为数组，体现 TA 的分条习惯），两侧间隔 < 30 分钟才算一对。按场景分类后每类保留最好的若干对（长度适中、非纯表情）。
4. **风格指纹**：`buildFingerprintFromLines` 改用全部 `targetLines`（不再只取最后 400）；补充 `avgBubblesPerTurn`（连发条数）与 `activeHours`，若 `StyleFingerprint` 类型需扩展，同步改 `spec.ts` 读写与 `mergePersonaSpecPatch` 保留逻辑。
5. **称呼**：统计 TA 发言里出现在句首/句尾、指向你的高频短称呼，写入 `userImpression` 的称呼字段（字段名以 `user-impression.ts` 现有定义为准），仅在该字段为空时写。

### 4.4 蒸馏管线改造（`distiller.ts`）
- 输入新增 `selfName?: string`（「我」是谁），`targetSpeaker` 仍为 TA。
- **画像 / 分析 / 人设** 三步的 user 内容改为：统计摘要 + 口头禅（带次数）+ 采样原话 + 6~10 组真实对话对（按场景挑）。
- **共同记忆改为 map-reduce**：
  - `chunks.ts` 把完整对话（双方都要，带时间）按时间切成每段 ≤ 6000 字的块，最多取 12 块（超出则按时间均匀挑，优先消息密集的日子）。
  - map：每块调用一次模型，要求输出 JSON `[{ date, event, feeling, importance(1-5), quote? }]`，提示词写进 `prompts.ts`（新常量 `MEMORY_CHUNK_EXTRACT_PROMPT`），**明确要求只写记录里真实出现的事、不要编**。并发 3，单块超时 45s，失败的块跳过并记 warning。
  - reduce：规则去重（同日期 + 事件相似）→ 按 importance 和时间排序 → 交给 `MEMORIES_BUILDER_PROMPT` 生成 `memoriesMd`；同时把每条记忆写进 `memoryStats`（复用 `memory-lifecycle.ts` 的 `memoryKey` / `baseImportance`）。
- **few-shot**：`fewShotExamples` 优先用 `pairs` 里的真实对，每场景 1–2 组，总数 ≤ 8；不足时再用模型生成的补齐。来源字段标记 `source: 'chatlog'`（若类型无此字段则新增并在读取白名单里加上——注意 `repository.ts` 的字段白名单，历史上漏过一次）。
- **离线兜底**（`llm.canCall === false` 或模型全失败）：用语料包生成 persona.md 的说话风格段（口头禅、平均句长、连发习惯、活跃时段）、few-shot 用真实对、memories.md 列出「记录里最常聊的话题 + 跨度最大的几天」的客观摘要，**不编造事件**。
- 返回结构里的 `stages` 改为真实阶段列表（供 PR-3 进度流复用），每阶段 `{ id, label, status, ms, detail? }`。
- 把管线拆成可被进度流驱动的形式：`distillPersona(input, { onStage?, signal? })`，`signal` 中止时停止后续模型调用并抛 `AbortError`；`pipeline-v3` 继续调用同一函数保持兼容。

### 4.5 成本与时长护栏
- 模型调用总数上限：画像 1 + 分析 1 + 人设 1 + 记忆 map ≤ 12 + 记忆 reduce 1 + 结构化 1 = **≤ 17 次**。在 PR 描述里写清楚预计耗时与次数。
- 单次 prompt 不超过 ~12k 字。

### 4.6 测试
- `tests/distill-corpus.test.ts`：用 PR-1 的 fixture 构造语料，断言口头禅不含停用词、采样覆盖首中尾三段时间、pairs 时间间隔规则、称呼提取、corpus.json 读写。
- `tests/distill-pipeline.test.ts`：mock `chatCompletion`，断言 map 被调用次数 ≤ 12、某块失败时整体仍成功并带 warning、abort 后不再调用模型、离线路径产出的 memories 里不出现 fixture 中不存在的事件。
- 现有 `persona-tuning-ui-and-soul-eval`、`create-bot-basics` 等测试必须继续通过。

### 4.7 验收
- 用一份合成的 2000 条对话 fixture 离线蒸馏：persona.md 里的口头禅确实是 fixture 里 TA 高频且「你」不常说的；few-shot 是原话。
- 有模型时（网关在线才测，测完在 PR 里贴结果，未测要写明）：memories.md 里的每条事件都能在 fixture 里找到出处。

---

## 5. PR-3 `feat/distill-progress-wizard` — 蒸馏进度流 + 导入向导

### 5.1 SSE 接口 `POST /api/persona/distill/stream`
- 请求体同 `pipeline-v3` + `selfName`。响应 `text/event-stream`，事件：
  - `stage`：`{ id, label, status: 'running'|'done'|'skipped'|'failed', detail? }`（如「正在读第 3/8 段聊天，提取共同记忆」）
  - `warning`：`{ message }`
  - `done`：与 pipeline-v3 相同的结果结构
  - `error`：`{ message }`（中文、可操作，如「模型网关连不上，已改用离线蒸馏」——注意离线兜底时**不是** error，而是 warning + 正常 done）
- 客户端断开（`request.signal` aborted）时把 signal 传给 `distillPersona`，停止后续调用，不留下半成品角色（保存放在最后一步；若已保存则不回滚，但前端提示）。
- SSE 的写法参照现有 `/api/chat/stream`，保持一致的心跳与编码方式。

### 5.2 导入向导（重写 `src/components/ImportModal.tsx`，组件拆到 `src/components/persona/import/`）
三步：
1. **选文件或粘贴**：拖拽 / 选择 / 粘贴；说明支持的格式（与 PR-1 一致，不要写没实现的格式）；提示「聊天记录只保存在本机」。
2. **确认双方**：调用 `/api/persona/parse` → 显示识别出的格式（可手动改）、时间跨度、参与者列表（名字、条数、3 句示例）。用户点选「TA 是谁」和「我是谁」（默认：发言最多的两人里，非 TA 的那个是我；参与者 > 2 人时提示「这是群聊，只会学习 TA 一个人」）。可选时间范围筛选。TA 发言 < 50 条时黄色提示「样本偏少，像度会打折」。角色名默认填 TA 的昵称（不再用文件名）。
3. **蒸馏中 → 完成**：竖向阶段列表实时更新，可「取消」；完成后展示：识别出的口头禅、3 条共同记忆预览、2 组真实对话示例、「开始聊天」按钮（沿用现有 `onSuccess` 跳转逻辑）。失败时保留第 2 步的选择，可直接重试。
- 遵循现有设计变量（`var(--bg-secondary)` 等）、深浅色主题、`768/1024` 断点（见 `responsive-layout` 约定：手机上为全屏抽屉）。
- `/create`（`PersonaStudio`）里如果有「导入聊天记录」入口，改为复用同一组件；没有就不加。

### 5.3 测试
- SSE 路由：mock 蒸馏函数，断言事件顺序、abort 传递、离线时 done 带 warning。
- 向导里的纯逻辑（默认选人、样本偏少判断、群聊判断）抽成 `src/lib/persona/import-wizard.ts` 纯函数并单测。

### 5.4 验收（必须用浏览器面板实测，按 AGENTS 的 preview 流程）
- 用 perf-sandbox 或独立沙盒数据目录（**不要写进用户真实 `exes/`**），导入 PR-1 的 wechat-block fixture，截图三个步骤与完成页；深色模式和 375 宽各截一张。
- 中途取消后，`exes/` 里没有多出半成品角色。

---

## 6. PR-4 `feat/append-chatlog` — 给已有角色追加聊天记录

- 入口：右栏角色资料区（`RightInspector.tsx`）加「补充聊天记录」，复用 PR-3 向导的第 1、2 步（TA 默认锁定为角色已记录的 `targetName`，可改）。
- 新接口 `POST /api/personas/[slug]/corpus`（SSE，事件同 5.1）：
  1. 先自动建快照（复用现有快照能力，`kind: 'auto'`，reason「追加聊天记录前」），方便一键回滚。
  2. 解析 → 与已有 `corpus.json` 合并（按 时间+发送人+内容 去重）。
  3. 只对**新增**部分跑记忆 map，reduce 时与现有 memories 去重合并；指纹与口头禅基于合并后全量重算；few-shot 池合并后按场景重选。
  4. 性格只做微调，复用 `baselineTraits ± 0.20` 护栏，不重写 persona.md 主体，只更新「说话风格」相关段落（若段落定位困难，退而追加一个「## 从新聊天记录补充的观察」小节，并在 PR 里说明）。
- 删除 Mongo 版 `src/app/api/personas/[slug]/parse/route.ts` 和 `/api/persona/merge` 里的纯文本追加分支（先 grep 确认无调用；`merge` 的 correction 分支若仍被调用则保留）。
- 资料区显示语料概况（共 N 条、时间跨度、最近一次导入时间）和「删除本地原始语料」按钮（删 `corpus.json`，不影响已蒸馏的人设）。
- 测试：去重合并、只对新增跑 map（mock 计数）、快照已创建、护栏生效、删除语料。
- 验收：浏览器实测追加一份新 fixture，截图；回滚快照后角色恢复。

---

## 7. PR-5 `feat/distill-fidelity-eval` — 还原度评测（纯规则，不调模型打分）

用户偏好纯规则评测（见 `docs/persona-eval-baseline.md` 与 `src/lib/persona/eval/`）。
- `eval/distill-fidelity.ts` + `npm run eval:distill`：
  1. 读一份聊天记录（默认用合成 fixture；也可 `-- --file <path>` 指向用户本地文件，**结果只打印不保存原文**）。
  2. 按时间留出最后 10% 的真实对话对作为考题，其余 90% 蒸馏。
  3. 对每道题，用蒸馏出的角色生成回复（有模型走模型，`--offline` 走离线兜底）。
  4. 规则打分并与真实回复对比：平均句长差、连发条数差、emoji/标点习惯、口头禅命中率、是否出现客服腔词表（复用 `eval/metrics.ts` 已有指标，缺的补）。
  5. 输出总分与分项，写入 `docs/distill-fidelity-baseline.md`（只写分数，不写原话）。
- 单测覆盖打分函数。CI 只跑 `--offline`。

---

## 8. PR-6 `chore/legacy-cleanup-docs` — 遗留清理与文档对齐

1. **删除无引用的旧组件**：候选 `src/components/ChatWindow.tsx`、`IntakeWizard.tsx`、`SkillPanel.tsx`、`src/components/chat/*`、`src/components/ui/WeChat*.tsx`、`src/components/layout/Navbar.tsx`、`src/components/persona/PersonaSwitcher.tsx`、`PersonaCard.tsx`、`src/app/(dashboard)/persona/[slug]/page.tsx`（旧详情页）、`/api/persona/list`。
   - 流程：对每个候选用 `grep -rn "<文件名不含扩展>" src tests` 确认**除自身外无引用**再删；删一个跑一次 typecheck。有任何引用就保留并在 PR 里列出原因。
   - **不要动**登录/注册/邀请码/admin 相关页面与路由、`src/lib/db/`、`src/lib/auth/`（本计划范围外）。
2. **README.md 重写**：反映当前真实形态（零配置本地存储、本地网关、内置角色、导入蒸馏、群聊、主动消息、主要命令、可选 MongoDB/Docker）。注意 PR #95 正在改 README 截图：先看它是否已合并，未合并则基于其分支内容合并改动、保留其截图引用，避免冲突。
3. **文档**：`docs/ARCHITECTURE.md` 更新解析器与蒸馏数据流；`docs/DECISIONS.md` 新增 ADR-009「语料包 + 分段记忆抽取，原始语料只存本地」；`docs/PLAN.md` 加本计划的 PR 列表；`AGENTS.md` 第 3 节 `src/lib/parsers/` 的描述改成实际支持的格式。
4. 顺手修 lint 的 6 个 warning 中位于被保留文件里的（被删文件里的自然消失）。

---

## 9. 用户已确认的决定（2026-12-03）
- **默认网关端口改为 8000** → 见下方 PR-0。
- **原始语料保存在本机**：按 PR-2 的设计存 `exes/{slug}/corpus.json`（不进 Git、不上传、不打日志），PR-4 提供「删除本地原始语料」按钮。不需要再做「只存统计」的备选方案。

## 9.1 PR-0 `chore/default-gateway-8000` — 默认本地网关改为 8000（独立，可最先做）
属于「构建/配置默认值」类，按 B 类走独立 PR。改动点（`grep -rn 18630` 全仓核对，以下是 2026-12-03 的完整清单）：
- `src/lib/grok/models.ts:1` `LOCAL_GATEWAY_BASE_URL` → `http://127.0.0.1:8000/v1`
- `src/lib/storage/repository.ts:61` 默认 `llmBaseUrl`
- `src/app/api/settings/test-gateway/route.ts:29` 兜底地址
- `src/components/workspace/PortConfigPopover.tsx:31` 文案「本地网关 18630」→「本地网关 8000」
- `src/lib/settings/endpoint.ts:50` 识别本地网关：**8000 和 18630 都认作 `local_gateway`**（老用户设置里可能还存着 18630，不能因此被识别成「自定义」）；同文件 `splitBaseUrl('')` 的默认端口改 8000
- `src/components/settings/SettingsModal.tsx:246` 同理两个端口都认
- **不要改**用户已保存的设置（`.data/settings.json` 里已有值的保持原样，只改「没填时的默认值」），不做数据迁移
- 测试：`tests/port-config.test.ts` 改默认值断言并新增「18630 仍识别为本地网关」；其余测试里写死的 `18630` 只是传入参数的，可保持不动（它们测的是拼接 URL，不依赖默认值），若因默认值变化失败再改
- 文档：`AGENTS.md` 第 2 节、`README`（PR-6 会重写，PR-0 先只改 AGENTS.md）
- 验收：清空沙盒 `settings.json` 的 `llmBaseUrl` 后启动，设置面板与「配置端口」弹窗显示 8000，连通性测试打到 8000；把 `llmBaseUrl` 设为 18630 时仍显示为「本地网关」

## 10. 每个 PR 的通用要求
- 本地：`npm run lint && npm run typecheck && npm test && npm run build` 全绿，PR 描述贴实际输出摘要。
- PR 描述：背景、变更、验证证据（测试名 + 截图）、风险与回滚、未验证项（例如「网关未开，未做真模型实测」）。
- 用户界面文案用自然中文；错误提示要告诉用户下一步怎么做。
- 所有 fixture 均为合成数据；不得提交 `.env`、`exes/`、`.data/` 下任何内容。
- 写数据的实测一律用沙盒数据目录（参考 `.claude/launch.json` 的 perf-sandbox，用完把它的设置还原）。
- 新增 `PersonaSpec` / profile 字段：同步 `spec.ts` 序列化、`mergePersonaSpecPatch` 保留逻辑、`repository.ts` 读取白名单。
- 遇到本文件没覆盖的取舍，在 PR 描述「待审阅」一节写明你的选择和理由，不要停下来。

## 11. 审阅清单（我审 PR 时会看）
- [ ] 解析：每种格式有 fixture；unknown 不崩；系统消息被排除；时间没有用 `new Date()` 填充
- [ ] 蒸馏：模型调用次数 ≤ 17；记忆提示词要求「只写真实出现的事」；离线路径不编事件
- [ ] 隐私：原文不出本机、不进日志（`console.log` 不打印聊天内容）、不进 Git
- [ ] 零配置：无 Key / 无 Mongo / 网关不通时整条导入链路可用（离线兜底）
- [ ] 中止：取消蒸馏后不再调模型、不留半成品
- [ ] 兼容：`pipeline-v3`、`CreateBotModal`、对话建 Bot、`/create` 现有流程不回归
- [ ] 字段：新字段过了白名单与 merge 保留

## 进度
- [x] PR-0 https://github.com/NanQiaoMi/persona-bot/pull/97
- [x] PR-1 https://github.com/NanQiaoMi/persona-bot/pull/98
- [x] PR-2 https://github.com/NanQiaoMi/persona-bot/pull/99
- [x] PR-3 https://github.com/NanQiaoMi/persona-bot/pull/100
- [x] PR-4 https://github.com/NanQiaoMi/persona-bot/pull/102
- [x] PR-5 https://github.com/NanQiaoMi/persona-bot/pull/101
- [x] PR-6 https://github.com/NanQiaoMi/persona-bot/pull/103
