# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.

# PersonaBot v2.0 (Grok Edition) — 项目地图与工程规范

## 1. 项目定位
PersonaBot 是一个将**真实聊天记录蒸馏人物灵魂（五层人格 + 共同记忆）**与 **Grok 式实时全能大脑（DeepSearch 实时联网、Think 内心潜台词、多档人格尺度、时间感知与多模态交互）** 融为一体的沉浸式拟人 AI 对话工作台。

## 2. 技术栈
- **全栈框架**: Next.js 16 (App Router) + React 19 + TypeScript 5
- **样式**: Tailwind CSS v4 + CSS Variables（支持深空暗色 / 清爽亮色主题）
- **AI 与检索**: 纯 TypeScript 多阶段流式编排器（SSE）+ 默认本地网关 (`http://127.0.0.1:8000/v1`，旧默认端口 `18630` 的既有设置仍识别为本地网关；支持 `gpt-5.6`/`auto` 与 `gpt-image-2*` 表情包/拍照生图) + OpenAI/xAI Grok/DeepSeek 兼容接口 + 免 Key 实时搜索与 Tavily/Serper 双擎适配器 + 离线演示智能兜底
- **存储层**: 统一存储仓储层（默认 `exes/` + `.data/` 本地结构化文件及 `.data/generated-media/` 生成媒体持久化）
- **测试与 CI**: Vitest + ESLint + TypeScript (`tsc --noEmit`) + GitHub Actions

## 3. 核心目录结构
- `src/app/` — App Router 页面与 REST/SSE API 路由（唯一 `/` 入口，`/chat/[slug]`、`/create`、`/gallery`）
- `src/components/` — UI 组件（`workspace/` 三栏工作台含 `PersonaTuningPanel` 性格脾气调音台、`persona/` 蒸馏向导、`settings/` 模型配置舱）
- `src/lib/storage/` — 统一存储仓储层（本地结构化文件 + 快照回滚与灵魂包导入导出 + 内置标杆角色自动初始化）
- `src/lib/backup/` — 整体备份与恢复（自带 tar 读写、校验、整目录替换与 7 天内撤回），以及每周自动备份 (`auto-backup.ts`)
- `src/lib/media/` — 图片：你发的照片单独存成 `user_*` 文件，聊天里只留地址 (`user-photo.ts`，备份总会带上)；回复后用一句话记下拍了什么 (`photo-note.ts`，存在消息的 `photoNote` 上)；新图存成 WebP，`compact-media.ts` 原位压缩已有图片（文件名不变，所以判断格式一律用 `image-format.ts` 看文件头，不看扩展名）；缩略图与回收清理
- `src/lib/chat/` — 单聊与群聊共用的聊天逻辑：完整记录翻页与搜索、停止与切换同步、重新生成与改了重发 (`edit-turn.ts`、`last-turn.ts`；群聊在 `group-orchestrator.ts` 的 `planRedo`，第一句新回复出来才换掉旧的)、收藏 (`favorites.ts`，标记存在消息的 `favoritedAt` 上，不另存清单)、相处回顾 (`recap.ts` 只做本机统计；TA 写的一句话在 `persona/recap-note.ts`，点了才调用模型，存在 `memory-state.json` 的 `recaps` 里，随聊天清空与恢复)
- `src/lib/group/` — 群聊：发言调度、自发闲聊、未读与长期记忆 (`group-memory.ts`，每群一份摘要存在 `groups/<id>/memory-state.json`，不与单聊互通)
- `src/lib/ui/read-aloud.ts` — 朗读：只用浏览器自带语音合成，声音与语速按角色存在当前浏览器；新消息实时到达处调用 `readNewMessage`，加载旧记录不调用
- `src/lib/usage/` — 模型调用的用量日志与后台调用开关；凡是请求模型、生图、搜索服务都要包在 `meterCall` 里，日志不写正文、地址和密钥
- `src/lib/persona/` — 内置 Grok 标杆角色库、全套重写 Prompt、纯 TS 五阶段蒸馏引擎、性格思维与作息引擎、自动记忆与习惯自进化 (`evolution.ts`)（按 `reviewedUntil` 接着看，没整理成会补）、不靠模型的要紧事规则 (`life-facts.ts`)、记忆逐条管理与「不要再记」(`memory-items.ts`)、记忆出处（`memory-evidence.ts`，原话与消息编号存在 `memoryStats[].source`，没有原话的记忆、习惯不写入；整理时模型先给你的每句话标是否要紧，标了却没写进记忆的由 `missedVitalFacts` 补上；习惯和对你的观察还要过 `lasting-habit.ts`，原话只是一次性的事就不要）、「关于我」(`about-me.ts`)、往事检索 (`episodic-recall.ts`) 与 Prompt 组装器
- `src/lib/persona/my-moments.ts` — 你发的朋友圈（`.data/my-moments.json`）：可见范围、错开的点赞与评论、回复；`moment-directive.ts` 让单聊接得上，群里一律不带
- `src/lib/proactive/` — 主动消息：`outreach-service.ts`（随机找你，受概率与次数限制）与 `date-service.ts`（到点提醒、生日，准点且每条只发一次）
- `src/lib/grok/` — DeepSearch 联网、人格模式修饰器、时间感知主动破冰、SSE 流式编排器
- `src/lib/emotion/` — PAD 三维情绪状态机、6 原型脾气/4 档关系阶段、时间衰减与好感度引擎
- `src/lib/parsers/` — 纯 TS 9 格式聊天记录自动识别与解析器（微信留痕/WeChatMsg TXT/CSV、微信单行 TXT、QQ TXT、iMessage TXT、Telegram JSON、通用 JSON、HTML、纯文本「昵称: 内容」）
- `eval/` 与 `tests/` — 真模型灵魂对抗评测 (`persona-live-eval.ts`)、蒸馏还原度纯规则评测 (`distill-fidelity.ts`) 与 Vitest 自动化测试套件
- `e2e/` — 浏览器检查（Playwright）：`server.mjs` 起模拟网关、临时数据目录和正式构建的应用，并拦下其他一切外部请求；新用例按角色分文件，免得并行时互相影响；会动到共用数据的（设置、备份恢复）放进 `*.solo.spec.ts`，等其他跑完再单独跑
- `scripts/launch.mjs` — 双击「启动 PersonaBot.cmd」时运行：代码变过才构建，同时只开一份，不替用户启动网关；判断都在 `launch-lib.mjs`，方便测试
- `docs/` — 架构文档（`ARCHITECTURE.md`）、演进计划（`PLAN.md`）、决策记录（`DECISIONS.md`）

## 4. 常用开发与验证命令
```bash
npm install            # 安装依赖
npm run dev            # 启动本地开发服务器 (http://localhost:3000)
npm run dev:lan        # 允许同一 Wi-Fi 的手机访问（需口令，终端会显示）
npm run lint           # ESLint 静态检查
npm run typecheck      # TypeScript 类型检查
npm test               # 运行 Vitest 自动化测试
npm run test:e2e       # 浏览器检查常用流程（先 npm run build；首次先 npx playwright install --only-shell chromium）
npm run eval:persona   # 运行离线人格回归评分
npm run eval:persona:live -- --offline   # 运行 15 场景灵魂对抗评测（去掉 --offline 连本地/云端 LLM）
npm run eval:distill -- --offline        # 运行蒸馏还原度纯规则评测
npm run eval:checkup -- --list           # 真模型体检（合成聊天、只连本机网关；会消耗调用，跑之前先问用户）
npm run build          # 验证 Next.js 生产构建
```

## 5. 开发铁律与禁忌
1. **禁止引入 Python 子进程**：所有聊天记录解析、角色蒸馏与文件管理必须使用纯 TypeScript 实现，严禁 `spawn('python', ...)`。
2. **Next.js 16 异步 Params**：所有动态路由页面与 API Route 中的 `params` 均是 `Promise`，必须先 `await params`。
3. **零配置开箱即用**：任何核心路由或工作台操作不得在未配置 `LLM_API_KEY` 时直接抛出 500 崩溃，必须走本地仓储与离线演示兜底。
4. **严禁直推主分支与越权合并 PR**：所有改动必须走功能分支 + 本地四项检查全绿 + PR + CI 全绿流程。
5. **严禁提交密钥**：`.env`、真实 API Key 与用户隐私聊天记录不得提交至 Git 仓库。
6. **读写本机文件只从 `@/lib/node-io` 引入 `fs` / `path`**：直接引入会让构建把 `exes/`、`.data/` 等私人数据复制进 `.next/standalone`（见 ADR-016）。
