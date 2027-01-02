# PersonaBot v2.0 (Grok Edition)

基于 **Next.js 16 + React 19 + 纯 TypeScript** 的沉浸式拟人 AI 对话工作台。将**真实聊天记录蒸馏人物灵魂（五层人格 + 共同记忆）**与 **Grok 式实时全能大脑（DeepSearch 实时联网、Think 内心潜台词、多档人格尺度、PAD 情绪与 6 原型脾气状态机、主动破冰与群聊）**融为一体，**零配置开箱即用**。

## 核心特性

- **零配置本地优先**：无需数据库或外部 Python 环境，默认以 `exes/` + `.data/` 本地结构化文件持久化；内置标杆角色自动初始化，未配置模型密钥时自动走离线规则兜底。
- **9 种聊天记录解析与三步灵魂蒸馏**：支持微信（留痕/WeChatMsg TXT/CSV、单行 TXT）、QQ TXT、iMessage TXT、Telegram JSON、通用 JSON、HTML 与纯文本「昵称: 内容」；自动识别格式与说话人，通过 SSE 实时推送蒸馏进度并支持随时中止。
- **语料包与增量追加**：规则先压缩为本地专属语料包（`exes/{slug}/corpus.json`，**仅存本机，不上传、不进日志**），共同记忆按时间分段 map-reduce 抽取并校验出处；支持对已有角色追加新聊天记录（自动建快照、去重合并、仅对新增片段抽记忆、随时一键回滚或删除本地原始语料）。
- **Grok 式三栏工作台**：左栏角色切换与群聊、中栏 SSE 分段流式对话（可折叠「🌐 联网轨迹 + 💭 内心潜台词」、多条短消息连发 `[BURST]`、情境自拍与表情包）、右栏情绪雷达、7 维性格/脾气调音台、`memories.md` 记忆库与历史快照回滚。
- **多模型网关与实时联网**：默认适配本地网关（`http://127.0.0.1:8000/v1`，兼容旧端口 `18630`）与 OpenAI / xAI Grok / DeepSeek 兼容接口；内置免 Key 实时搜索 + Tavily/Serper 双擎自适应。
- **纯规则自动化评测**：内置人格还原度与去 AI 味评测（`eval:persona`、`eval:persona:live`、`eval:distill`），不调用裁判模型即可稳定回归。

## 界面预览

> 以下界面截图基于本地模拟数据捕获（不含任何真实密钥或隐私数据）。

### 浅色工作台与主动多媒体消息

![浅色工作台与主动多媒体消息](docs/images/workspace-light.png)

### 深色模式工作台

![深色模式工作台](docs/images/workspace-dark.png)

### 主动照片与沉浸式灯箱预览

![主动照片与沉浸式灯箱预览](docs/images/proactive-media-lightbox.png)

### PAD 情绪状态机与人设调校面板

![PAD 情绪状态机与人设调校面板](docs/images/persona-tuner.png)

| PAD 情绪状态与亲密度面板 | 长期记忆库 (`memories.md`) 侧栏 |
| --- | --- |
| ![PAD 情绪状态与亲密度面板](docs/images/pad-emotion-panel.png) | ![长期记忆库侧栏](docs/images/long-term-memory-sidebar.png) |

### 多角色切换与移动端适配

| 多角色无缝切换（陈野） | 移动端窄屏工作台 (`390×844`) |
| --- | --- |
| ![多角色无缝切换](docs/images/multi-persona-switch.png) | ![移动端窄屏工作台](docs/images/mobile-workspace.png) |

### 角色灵魂蒸馏、引力场广场与空状态

| 5 阶段角色蒸馏引导 (`Persona Studio`) | 角色引力场广场 (`Persona Gallery`) | 空数据 / 筛选空状态 |
| --- | --- | --- |
| ![角色蒸馏引导](docs/images/onboarding-flow.png) | ![角色引力场广场](docs/images/persona-marketplace.png) | ![空状态兜底](docs/images/error-empty-state.png) |

### 模型网关设置与价格表

| 本地网关与模型切换舱 | API 模型价格表 |
| --- | --- |
| ![模型切换舱](docs/images/settings-model-switcher.png) | ![API 模型价格表](docs/images/models-pricing-list.png) |

## 快速开始

### Windows：双击启动

先装好 [Node.js](https://nodejs.org)（20.9 以上），在项目文件夹里运行一次 `npm install`。之后双击「启动 PersonaBot.cmd」就行：第一次和更新后会先准备一会儿，好了自动打开页面；已经开着就只打开页面；关掉那个窗口就是退出。想放到桌面：右键它 → 发送到 → 桌面快捷方式。

它不会替你打开模型网关，网关没开时窗口里会提醒，TA 先用离线回复。

### 本地开发（零配置开箱即用）

```bash
npm install
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000) 即可使用。若本机未启动模型网关也未填写 API Key，对话与蒸馏均会自动走离线规则兜底；你可以在工作台左下角「设置」中可视化切换本地网关或云端模型。

### 用手机 / 平板访问

默认只有本机能打开。要让同一 Wi-Fi 下的设备访问：

```bash
npm run dev:lan
```

终端会显示手机要打开的地址和访问口令，每台设备输一次记住 90 天。日常使用建议先 `npm run build` 再 `npm run start:lan`，手机上更快。局域网走的是 http，请只在自己信任的 Wi-Fi 下使用；手机浏览器在 http 下不开放麦克风，语音输入用不了。

### 环境变量（全部可选）

也可通过 `.env.local` 注入配置（无 `.env.local` 时照常运行）：

| 变量名 | 说明 | 默认值 |
|---|---|---|
| `LLM_BASE_URL` | OpenAI / Grok / DeepSeek 兼容接口或本地网关地址 | `http://127.0.0.1:8000/v1` |
| `LLM_API_KEY` | 模型 API 密钥（本地网关可留空） | 空（离线兜底） |
| `LLM_MODEL` | 默认对话模型 | `gpt-5.6` |
| `PERSONABOT_DATA_ROOT` | 自定义本地数据根目录（覆盖 `exes/` 与 `.data/` 位置） | 项目根目录 |
| `PERSONABOT_ACCESS_CODE` | 访问口令（至少 6 位）；设置后所有设备都要先输入 | 空（仅本机可访问） |
| `TAVILY_API_KEY` / `SERPER_API_KEY` | 可选高精度联网搜索 Key | 免 Key 公开检索 |
| `ENCRYPTION_KEY` | 用来加密保存在本机的 API Key | 空（明文保存在本机） |

### Docker 部署（可选）

```bash
cp .env.example .env
# 按需编辑 .env
mkdir -p exes .data
npm run docker:prod
```

角色、聊天与设置保存在 `exes/` 和 `.data/`。容器以 UID 1001 的普通用户运行，**Linux 主机**需先让它能写这两个目录，否则保存会失败：

```bash
sudo chown -R 1001:1001 exes .data
```

之后若要改回直接用 `npm run` 启动，再把这两个目录的所有者换回自己。

## 项目结构

```text
persona-bot/
├── src/
│   ├── app/                    # Next.js 16 App Router 页面与 API 路由（/、/chat/[slug]、/create、/gallery、/models、/settings）
│   ├── components/             # UI 组件（workspace/ 三栏工作台、persona/ 蒸馏工作室与三步导入向导、settings/ 模型配置舱）
│   └── lib/
│       ├── emotion/            # PAD 三维情绪引擎、6 原型×3 档脾气与 4 档关系阶段
│       ├── grok/               # DeepSearch 联网、人格模式、主动破冰与 SSE 流式编排
│       ├── parsers/            # 纯 TS 9 格式聊天记录自动识别与解析器
│       ├── persona/            # 多阶段蒸馏（8 个 DistillStageId）、corpus/ 语料包与增量追加、自进化、Prompt 组装与 eval/
│       └── storage/            # 统一存储仓储层（本地 exes/ + .data/ 为主、快照回滚与灵魂包）
├── eval/                       # 对抗剧本评测 (persona-live-eval.ts) 与蒸馏还原度评测 (distill-fidelity.ts)
├── tests/                      # Vitest 自动化测试套件与合成聊天 fixture
└── docs/                       # 架构文档、ADR 决策记录、演进计划与评测基线
```

## 核心 API 路由

### 导入与蒸馏
- `POST /api/persona/parse` — 纯解析聊天记录（支持 `multipart/form-data` 或 JSON + `forceFormat`，不落盘）
- `POST /api/persona/distill/stream` — SSE 流式蒸馏新角色（推送 `stage` / `warning` / `done` / `error`，支持取消）
- `POST /api/persona/pipeline-v3` — 兼容同步蒸馏接口（用于 3 步极速设定）
- `GET / POST / DELETE /api/personas/[slug]/corpus` — 查看本地语料概况、SSE 增量追加聊天记录、删除本地原始语料

### 角色与对话
- `GET / POST /api/personas` — 角色列表与创建
- `GET / PUT / DELETE /api/personas/[slug]` — 角色详情、调音台补丁更新与删除
- `POST /api/personas/[slug]/snapshots/rollback` — 一键回滚历史快照
- `POST /api/chat/stream` — 单聊 / 群聊多阶段 SSE 流式对话

### 设置与系统
- `GET / PUT /api/settings` & `POST /api/settings/test-gateway` — 模型网关配置与连通性测试
- `GET /api/health` — 健康检查

## 开发与验证命令

```bash
npm run dev                            # 启动本地开发服务器 (http://localhost:3000)
npm run lint                           # ESLint 静态检查
npm run typecheck                      # TypeScript 类型检查
npm test                               # 运行 Vitest 自动化测试
npm run test:e2e                       # 浏览器检查常用流程（先 build；首次先 npx playwright install --only-shell chromium）
npm run eval:persona                   # 运行离线人格回归评分
npm run eval:persona:live -- --offline # 运行 15 场景灵魂对抗评测
npm run eval:distill -- --offline      # 运行蒸馏还原度纯规则评测
npm run build                          # 构建 Next.js 生产版本
```

## 技术栈

- **全栈框架**: Next.js 16 (App Router) + React 19 + TypeScript 5
- **样式**: Tailwind CSS v4 + CSS Variables（深空暗色 / 清爽亮色双主题）
- **存储**: 本地结构化文件（`exes/` + `.data/`）
- **测试与 CI**: Vitest + ESLint + TypeScript + GitHub Actions

## 许可证

MIT
