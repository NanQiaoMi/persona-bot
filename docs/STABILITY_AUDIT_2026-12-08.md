# PersonaBot v2.0 稳固性与修复检查报告

- 报告日期：2026-12-08
- 审计基线：`0446d70c3f2f8ef400a873ffdd2285d39a1b8fa2`（`master`）
- 工作区状态：存在未提交改动（`.gitignore`、`eslint.config.mjs`、`tsconfig.json` 及若干未跟踪文档）。本报告只针对上述提交中的已跟踪源码；未审计工作区里的未提交改动。
- 审计方式：3 个只读审计 agent（runtime `max`、storage `high`、persona `high`）分域扫描，主 agent 对关键证据做二次抽查。
- 代码变更：无。
- 运行验证：本报告为静态审计，未运行 `dev`、`build`、`test`。P0/P1 结论需在修复前补运行时复现。

## 0. 结论摘要

去重合并后共 **24 项**发现：**2 个条件性 P0、13 个 P1、9 个 P2**。

两个 P0 是否成立取决于部署边界：

- 如果服务只在本机、单用户、且没有浏览器跨站或其他本地进程访问，P0 可利用面会缩小，但 **不应豁免修复**。
- 如果服务暴露到局域网、公网、Docker 端口，或存在多用户/多实例，两个 P0 均成立，且应作为发布阻断项。

当前最需要先处理的风险：

1. **鉴权与 owner 缺失**：48 个 API 路由中只有 4 个使用 `withAuth`，角色、灵魂包、会话、媒体生成等接口没有资源归属校验。
2. **密钥与出站边界失守**：设置接口明文回显模型/搜索 Key；网关测试接口接受任意 `baseUrl` 并可复用已存 Key；JWT 使用默认 secret 兜底。
3. **并发与取消不可靠**：同频道没有互斥，`inflight` 被无条件覆盖；回合末用请求开始时的快照整包写回情绪；客户端断连后上游生成不中止。
4. **数据一致性不足**：损坏 JSON 被静默当空数据；角色七文件并行写、bundle 先写人格后写会话，均非事务；bundle 不校验 `schemaVersion`，导入时忽略 `snapshots`。
5. **导入与资源边界**：2MB 以上合法 JSON 会被格式检测截断；蒸馏/语料接口缺少 body 上限；远端图片下载无大小上限，媒体无 GC。

已确认的正面基线：

- 16/16 个动态 API 路由均使用 `params: Promise` 并 `await`，未发现 Next.js 16 异步 params 违规。
- 未发现 Python 子进程或 `child_process` 调用。
- 媒体文件名有 `SAFE_MEDIA_FILENAME_RE` 防护，未发现直接路径穿越。
- 解析器对非法时间戳做了范围校验（`src/lib/parsers/formats/shared.ts:71`），此前疑似 500 的问题不成立。
- Vitest 使用隔离的临时数据根目录（`vitest.config.ts`、`tests/setup/isolated-data-root.ts`），测试不会读写真实 `exes/` 与 `.data/`。
- `deletePersona` 使用多把锁并重试 `ENOTEMPTY`（`src/lib/storage/repository.ts:470` 附近），是值得保留的并发处理模式。
- `distill/stream` 确实把 `request.signal` 接到了内部 `AbortController`（`src/app/api/persona/distill/stream/route.ts:64`），问题主要在 `pipeline-v3` 没有同样处理。

## 1. 范围、方法与严重级

### 1.1 范围

- API：`src/app/api/` 下 48 个 `route.ts`。
- 核心库：`src/lib/` 下 136 个文件，重点覆盖 `grok`、`storage`、`media`、`persona`、`parsers`、`emotion`、`auth`、`db`。
- 测试与评测：`tests/` 89 个测试文件、`eval/` 两个评测脚本。
- 工程门禁：`.github/workflows/ci.yml`。
- 文档：`README.md`、`docs/ARCHITECTURE.md`、`docs/PLAN.md`、`docs/DECISIONS.md`、`docs/persona-eval-baseline.md`。

### 1.2 方法

- 静态阅读 + `rg` 交叉检索 + 关键函数逐段核对。
- 三个 agent 分域独立审计，主 agent 对 P0/P1 证据逐条抽查，避免单一 agent 误报。
- 只记录能从代码直接证明的问题；不能确认的写入“待确认”，不把推测当结论。

### 1.3 未覆盖

- 未做运行时复现、压力测试、真模型调用、浏览器端到端测试。
- 未做依赖 CVE 扫描（建议单独执行 `npm audit` 或引入 Dependabot）。
- 未审计工作区未提交改动与未跟踪文件。
- 未评估具体部署环境的网络暴露面；这直接决定两个 P0 的最终定级。

### 1.4 严重级定义

| 级别 | 定义 |
|---|---|
| P0 | 可直接导致密钥/隐私外泄、跨用户数据读写、令牌伪造或不可恢复数据丢失；默认配置即可触发，或部署边界未确认前按最高风险处理。 |
| P1 | 核心流程在并发、断连、大输入或上游故障下丢数据/不可用；有临时绕过手段，但不应长期保留。 |
| P2 | 边界场景、可观测性、质量门禁、文档与编码支持问题；不阻断主流程，但会降低可维护性与用户信任。 |

## 2. 发现索引

| 编号 | 级别 | 主题 | 关键证据 |
|---|---|---|---|
| SEC-01 | P0（条件性） | 敏感路由缺少鉴权与 owner 隔离 | `src/lib/auth/middleware.ts:11`、`src/lib/storage/types.ts:69` |
| SEC-02 | P0（条件性） | Key 明文回显、任意出站 SSRF、默认 JWT | `src/app/api/settings/route.ts:13`、`src/lib/auth/jwt.ts:3` |
| SEC-03 | P1 | 鉴权体系覆盖不一致 | 仅 4/48 路由使用 `withAuth` |
| SEC-04 | P1 | 生成媒体公开缓存且无归属 | `src/app/api/media/[filename]/route.ts:9` |
| SEC-05 | P2 | Key 落盘未加密，`ENCRYPTION_KEY` 未使用 | `src/lib/storage/repository.ts:853` |
| RUN-01 | P1 | 同频道并发无互斥，inflight 被覆盖 | `src/lib/chat/inflight.ts:29` |
| RUN-02 | P1 | 情绪/好感度整包覆盖导致丢更新 | `src/lib/grok/stream-orchestrator.ts:1522`、`:1693` |
| RUN-03 | P1 | 客户端断连不中止上游生成 | `src/app/api/chat/stream/route.ts:133` |
| RUN-04 | P1 | SSE error 契约断裂，前端不消费 | `src/app/api/chat/stream/route.ts:109` |
| RUN-05 | P2 | 离线兜底静默，缺少分类/重试/熔断 | `src/lib/grok/stream-orchestrator.ts:1302` |
| RUN-06 | P2 | 输入校验与错误码不完整 | `src/app/api/chat/stream/route.ts:30` |
| STO-01 | P1 | MongoDB 适配名不副实，健康检查误导 | `src/app/api/health/route.ts:17`、`src/app/api/personas/[slug]/switch/route.ts:24` |
| STO-02 | P1 | 损坏 JSON 静默回退，角色多文件非事务 | `src/lib/storage/repository.ts:134`、`:421` |
| STO-03 | P1 | bundle/快照校验不足 | `src/lib/storage/repository.ts:778` |
| STO-04 | P1 | 大输入/媒体无资源上限，媒体无 GC | `src/app/api/persona/distill/stream/route.ts:47`、`src/lib/grok/image-generator.ts:264` |
| STO-05 | P2 | 锁只在单进程，部分写入路径无锁 | `src/lib/storage/repository.ts:149`、`:896` |
| PER-01 | P1 | `sulking` 可选字段读取丢失 | `src/lib/storage/repository.ts:391` |
| PER-02 | P1 | 大 JSON 格式检测被截断 | `src/lib/parsers/detect.ts:40` |
| PER-03 | P1 | `pipeline-v3` 无 body 上限/无 abort，非字符串输入 500 | `src/app/api/persona/pipeline-v3/route.ts:26` |
| PER-04 | P2 | HTML 数字实体可触发 `RangeError` | `src/lib/parsers/formats/html.ts:30` |
| PER-05 | P2 | 聊天语料可污染蒸馏 Prompt | `src/lib/persona/distiller.ts:483` |
| PER-06 | P2 | CI 评测门禁假绿 | `.github/workflows/ci.yml:35` |
| PER-07 | P2 | 文档与实现漂移 | `docs/persona-eval-baseline.md:20` |
| PER-08 | P2 | 聊天文件只按 UTF-8 解码 | `src/app/api/persona/parse/route.ts:52` |

## 3. 身份、授权与密钥

### SEC-01 [P0·条件性] 敏感路由缺少鉴权与 owner 隔离

**证据**

- 全仓只有 4 个 API 路由使用 `withAuth`：`src/app/api/auth/me/route.ts`、`src/app/api/user/settings/route.ts`、`src/app/api/personas/[slug]/emotion/route.ts`、`src/app/api/personas/[slug]/switch/route.ts`。
- `PersonaRecord` 没有 `ownerId` 或等价归属字段（`src/lib/storage/types.ts:69`），本地仓储也不按用户隔离。
- 灵魂包导出没有鉴权：`src/app/api/personas/[slug]/bundle/route.ts:5`。
- 会话写入没有鉴权，且请求体可直接覆盖 `emotionState`/`intimacy`：`src/app/api/conversations/route.ts:43`。
- 媒体生成没有鉴权：`src/app/api/media/generate/route.ts:11`。
- 设置读写没有鉴权：`src/app/api/settings/route.ts:4`、`:23`。
- 角色删除/合并没有鉴权：`src/app/api/persona/delete/route.ts:4`、`src/app/api/persona/merge/route.ts:4`。

**影响**

任何能访问服务的客户端都可以枚举、读取、修改、删除角色，导出灵魂包，写入会话与情绪，或消耗生图额度。若存在第二个用户或任何本地恶意进程，这直接构成跨用户数据访问。

**复现思路**

启动服务后，不带 `Authorization` 请求角色列表、bundle、会话写入和媒体生成接口；再用第二个用户或任意 HTTP 客户端访问同一 slug，观察是否返回/修改同一份数据。

**修复建议**

- 为 `PersonaRecord`、会话、媒体、快照增加 `ownerId`；内置预设使用 `ownerId: null` 且只读。
- 统一通过 `withAuth`/`withAdminAuth` 保护写接口；读接口按资源归属过滤。
- 设计一次迁移：为既有本地角色补 `ownerId`，无法确定归属的进入“未认领”状态，由显式迁移命令处理。
- 对公开只读接口建立白名单，并在报告中维护“路由 × 鉴权 × owner”矩阵。

**回归测试**

- 无 token 访问敏感接口返回 401。
- 用户 A 访问用户 B 的 slug 返回 403/404，且不泄漏资源是否存在。
- 预设角色对所有用户只读，写操作返回 403。

### SEC-02 [P0·条件性] Key 明文回显、任意出站 SSRF、默认 JWT

**证据**

- `GET /api/settings` 直接展开 `settings` 返回（`src/app/api/settings/route.ts:13`），而 `RuntimeSettings` 包含 `llmApiKey`、`tavilyApiKey`、`serperApiKey`（`src/lib/storage/types.ts:319`）。
- `PUT /api/settings` 把请求体直接交给 `saveSettings` 并原样返回（`src/app/api/settings/route.ts:25`）。
- `saveSettings` 只做对象展开，没有字段白名单，也没有加密（`src/lib/storage/repository.ts:853`）。
- `POST /api/settings/test-gateway` 接受请求体 `baseUrl`（`src/app/api/settings/test-gateway/route.ts:30`），在 `useStoredKey` 时读取已保存 Key（`:34`），随后向该地址发起请求（`:47`）。
- `JWT_SECRET` 有硬编码默认值兜底（`src/lib/auth/jwt.ts:3`）。
- `.env.example` 声明了 `JWT_SECRET`/`ENCRYPTION_KEY` 的占位项，但 `ENCRYPTION_KEY` 在 `src/` 中没有任何使用。

**影响**

- 任意访问者可读取模型与搜索 Key，直接造成费用损失与密钥泄露。
- 任意 `baseUrl` + 已存 Key 可把 Authorization 头发往攻击者控制的主机；也可用于探测内网、云元数据地址或本机其他服务。
- 默认 JWT secret 可被离线伪造，配合仅 4 个路由使用鉴权的现状，账号体系形同虚设。

**复现思路**

- 不带 token 请求 `GET /api/settings`，检查响应是否包含明文 Key。
- 以 `useStoredKey: true` 和外部/内网 `baseUrl` 调用网关测试接口，观察请求是否携带已存 Key。
- 用默认 secret 签发一个 token，访问 `withAuth` 路由，观察是否通过。

**修复建议**

- 设置接口只返回 `hasConfiguredKey` 等布尔状态；任何 Key 字段一律不回显。
- 用 `ENCRYPTION_KEY` 做 AES-GCM 等静态加密；日志、错误响应、审计事件全部脱敏。
- `baseUrl` 只能来自服务端允许列表或已保存设置；至少校验协议、主机、私网/链路本地/元数据地址，并禁止把已存 Key 发往不同主机。
- 生产环境缺少 `JWT_SECRET` 时启动失败；开发环境可生成临时 secret 但必须打印警告。
- 立即轮换已暴露的 Key，并把 `.env.example` 中的默认值改为明确的“必须替换”提示。

**回归测试**

- 设置响应中不存在任何 `*ApiKey` 字段。
- 任意外部 `baseUrl` 返回 400；已存 Key 不会被发往与保存网关不同的主机。
- 用默认 secret 伪造 token 访问受保护路由返回 401。
- 跨站表单/脚本式请求因缺少授权或校验而失败。

### SEC-03 [P1] 鉴权体系覆盖不一致

**证据**

- `withAuth` 只覆盖 4/48 路由；账号、邀请码、用户设置走一套体系，工作台主流程走另一套无鉴权接口。
- `README.md:79` 把 `JWT_SECRET`/`ENCRYPTION_KEY` 描述为“启用账号登录体系时”的配置，暗示登录是可选的。
- `personas/[slug]/switch` 同时使用 Mongo `Persona` 模型和 `withAuth`，而工作台角色 CRUD 使用本地仓储且无鉴权。

**影响**

用户会误以为账号体系提供了保护，但实际角色与会话接口完全绕过。两套数据源还可能导致“登录后看不到本地角色”或“切换角色查 Mongo 失败”的割裂体验。

**修复建议**

- 明确单一信任边界：要么工作台默认单用户本地模式并显式标注“无鉴权”，要么所有数据接口统一接入账号体系。
- 建立路由鉴权矩阵，区分公开只读、登录可读、owner 可写、管理员可写。
- 删除或收敛 Mongo `Persona` 与本地仓储的双写/双读路径。

**回归测试**

- 路由矩阵中的每个路由都有对应鉴权测试。
- 登录用户只能看到自己的角色；本地演示模式有明确 UI 提示与只读边界。

### SEC-04 [P1] 生成媒体公开缓存且无归属

**证据**

- `src/app/api/media/[filename]/route.ts:9` 使用 `public, max-age=31536000, immutable`。
- 媒体读取没有 owner 校验；文件名虽随机，但 URL 会出现在消息、日志、Referer、截图与导出文件中。
- 媒体生成接口没有鉴权（`src/app/api/media/generate/route.ts:11`），可被用来消耗生图额度。

**影响**

带人脸、生活场景或私密上下文的生成图片可能被长期缓存在 CDN/代理/浏览器中，且任何拿到 URL 的人都能访问。删除角色或消息后，缓存仍可能保留。

**修复建议**

- 对私人媒体使用 `private, no-store` 或短时签名 URL。
- 媒体记录增加 `ownerId` 与 `personaSlug`，读取时校验归属。
- 生成接口加鉴权、限流与配额；删除角色时级联清理媒体或标记待 GC。

**回归测试**

- 未授权请求媒体返回 401/403。
- 响应头不包含 `public` 长缓存。
- 删除角色后媒体不可再通过旧 URL 访问（或明确进入 GC 队列）。

### SEC-05 [P2] Key 落盘未加密，`ENCRYPTION_KEY` 未使用

**证据**

- `saveSettings` 把完整设置 JSON 写入 `.data/settings.json`（`src/lib/storage/repository.ts:853`）。
- 仓库内没有任何 `ENCRYPTION_KEY` 的读取或加解密实现；`README.md:79`、`docker-compose.yml:17` 只声明/透传变量，未在应用层使用。

**影响**

备份、磁盘快照、误提交或容器卷泄露都会直接暴露 Key。`ENCRYPTION_KEY` 的存在会让运维误以为已经加密。

**修复建议**

- 实现设置中敏感字段的静态加密，密钥来自 `ENCRYPTION_KEY`，并支持轮换。
- 或在文档中明确“本地明文存储”的风险，移除误导性的 `ENCRYPTION_KEY` 声明。
- 启动时检查 `.data/settings.json` 权限，至少限制为当前用户可读。

**回归测试**

- 落盘文件中不出现明文 Key。
- 轮换密钥后旧设置仍可解密；错误密钥启动时给出明确错误。

## 4. API、SSE 与运行时

### RUN-01 [P1] 同频道并发无互斥，inflight 被覆盖

**证据**

- `beginInflight` 无条件 `registry().set(key, ...)`（`src/lib/chat/inflight.ts:29`），没有检查已有 token。
- `stream` 路由在开始生成前直接调用 `beginInflight`（`src/app/api/chat/stream/route.ts:70` 附近），没有 409/排队/租约。
- `endInflight` 只删除 token 匹配的登记（`src/lib/chat/inflight.ts:35`），可以避免旧回合误删新回合，但不能阻止两个回合同时运行。
- 超过 3 分钟的登记会被直接删除（`src/lib/chat/inflight.ts:45`），长回复可能被误判为残留。

**影响**

两个标签页或两个客户端同时向同一频道发消息时，会并行生成两条回复、重复写会话、重复消耗 token，并在 UI 上互相覆盖“正在输入”状态。

**修复建议**

- 改为按频道租约：已有活跃 token 时返回 409 或排队，并让客户端明确展示“这一轮还在生成”。
- 租约带心跳/续期，而不是固定 3 分钟 TTL。
- 服务端生成幂等键（`clientRequestId`），避免重试导致重复回合。

**回归测试**

- 同一频道并发两个请求，只有一个进入生成，另一个得到 409/排队结果。
- 旧回合结束后不会删除新回合的 inflight 登记。

### RUN-02 [P1] 情绪/好感度整包覆盖导致丢更新

**证据**

- 流式回合使用请求开始时的 `persona.emotionState` 作为 `prevSnapshot`（`src/lib/grok/stream-orchestrator.ts:1384`）。
- 回合中先写一次 `updateEmotionAndIntimacy`（`:1522`），回合末再用同一个 `updatedEmotion` 整包写一次（`:1693`）。
- `updateEmotionAndIntimacy` 在锁内把传入的 `emotionState` 整体替换（`src/lib/storage/repository.ts:508`），不是基于最新记录做增量合并。
- `conversations` POST 也可以直接覆盖 `emotionState`/`intimacy`（`src/app/api/conversations/route.ts:43`）。

**影响**

两个并发回合或“聊天 + 手动改情绪”同时发生时，最后写入者会覆盖前一次的情绪、好感度、关系阶段与 `recentPad`，造成不可见的数据丢失。`sulking` 状态也可能被旧快照覆盖。

**修复建议**

- 给角色状态加 `version` 或 `lastUpdated`，写入时做 CAS；冲突时基于最新记录重算增量。
- 情绪更新改为“事件/增量”而不是整包快照；至少在锁内重新读取最新状态再合并。
- 客户端写会话时禁止直接覆盖情绪，或要求显式 `expectedVersion`。

**回归测试**

- 两个并发回合都增加好感度，最终值等于两次增量之和。
- 并发写入后 `recentPad`、`sulking`、关系阶段均保留。
- 过期版本写入返回 409，而不是静默覆盖。

### RUN-03 [P1] 客户端断连不中止上游生成

**证据**

- `ReadableStream.cancel()` 只设置 `clientGone = true`（`src/app/api/chat/stream/route.ts:133`）。
- `sendEvent` 在 `clientGone` 时直接丢弃事件（`:55` 附近），`shouldSkipDelays` 只用于跳过打字等待，不会取消上游请求。
- 上游 `fetch` 只有 `AbortSignal.timeout(60000)`（`src/lib/grok/stream-orchestrator.ts:872`），没有接收 `request.signal`。
- 没有看到对上游 `reader.cancel()` 的调用。

**影响**

用户关闭页面后，模型仍会继续生成、写库、生成媒体并计费。长回复或 DeepSearch 场景下资源浪费明显；如果用户快速重开，还可能叠加多个后台回合。

**修复建议**

- 把 `request.signal` 贯穿到 orchestrator、上游 `fetch`、流读取和媒体任务。
- 使用 `AbortSignal.any([request.signal, timeoutSignal])`，并在 `cancel()` 中主动 abort。
- 明确产品语义：断连是“停止生成”还是“后台完成”。若选择后台完成，需要有独立任务队列与幂等落库。

**回归测试**

- 收到第一个 token 后中止请求，断言上游连接被取消、没有新的 LLM 调用。
- 若产品选择后台完成，断言只落库一次且前端重连能拿到结果。

### RUN-04 [P1] SSE error 契约断裂，前端不消费

**证据**

- 后端捕获异常后发送 `event: error`，并把原始 `err.message` 放进 payload（`src/app/api/chat/stream/route.ts:109`）。
- 前端没有 `error` 事件分支；流式请求失败只走 `console.error("Streaming chat error:", error)`（`src/components/workspace/GrokWorkspace.tsx:1761`）。
- 非 2xx 响应也没有统一的用户可见提示。

**影响**

用户可能只看到空白、卡住或消息消失；原始内部错误可能泄漏路径、上游状态码或配置信息；没有重试入口。

**修复建议**

- 定义结构化错误码（如 `UPSTREAM_AUTH`、`UPSTREAM_RATE_LIMIT`、`TIMEOUT`、`INVALID_INPUT`），只向客户端发送安全文案。
- 前端显式消费 `error` 事件，展示 toast/消息气泡与“重试”按钮。
- 后端在发送 error 后确保流关闭，并记录脱敏后的服务端日志。

**回归测试**

- 模拟上游 401/429/500/超时，前端展示对应文案与重试入口。
- 断言响应中不含文件路径、Key、上游原始 body。

### RUN-05 [P2] 离线兜底静默，缺少分类、重试与熔断

**证据**

- 上游调用使用 `try/catch` 捕获所有异常后直接 `isDemoMode = true`（`src/lib/grok/stream-orchestrator.ts:1302`）。
- 事件里会带 `isDemoMode` 标签（`:1495`、`:1574`），但没有失败原因、错误码、重试或熔断。
- 网关搜索只读取 `settings?.llmApiKey`（`src/lib/grok/deep-search.ts:192`），没有回退到 `LLM_API_KEY` 环境变量。

**影响**

鉴权失败、限流、网络故障、模型不存在都会被伪装成“正常离线演示”，用户无法判断是配置问题还是产品降级，运维也缺少可观测信号。

**修复建议**

- 区分错误类型，发送 `degraded` 事件，包含用户可理解的 reason 与建议动作。
- 对 429/5xx/超时做有限重试与指数退避；连续失败进入短时熔断。
- 搜索网关的 Key 解析统一走同一套 settings/env 合并逻辑。

**回归测试**

- 模拟 401、429、500、超时，断言产生不同事件与日志。
- 熔断期内不再请求上游，恢复后自动半开。

### RUN-06 [P2] 输入校验与错误码不完整

**证据**

- `POST /api/chat/stream` 直接 `await request.json()`（`src/app/api/chat/stream/route.ts:30`），外层 `catch` 会把坏 JSON 变成 500。
- 没有 body 大小上限；`messages` 只检查是数组，没有校验元素结构、条数、单条长度、`imageUrl`/`timestamp` 类型。
- SSE 事件没有统一的最大长度限制。

**影响**

坏请求返回 500 而不是 400/413，污染错误率与告警；超大 body 或超长消息可能造成内存压力；脏数据进入仓储后影响后续解析与渲染。

**修复建议**

- 增加 Content-Length 预检 + 流式读取上限，超限返回 413。
- 对 `messages` 做 schema 校验，限制条数、单条长度、图片 URL 协议与域名。
- 统一错误响应格式，区分 400/401/403/404/409/413/429/500。

**回归测试**

- 坏 JSON 返回 400；超限 body 返回 413；非法消息元素返回 400。

## 5. 存储与媒体

### STO-01 [P1] MongoDB 适配名不副实，健康检查误导

**证据**

- `src/lib/storage/repository.ts` 没有任何 Mongo/mongoose 引用；唯一出现 “MongoDB” 的是注释（`:212`），说明语料不进 MongoDB。
- 健康检查只要看到 `MONGODB_URI` 就报告 `hybrid-local-mongo`（`src/app/api/health/route.ts:17`）。
- `personas/[slug]/switch` 使用 `connectDB()` 查询 Mongo `Persona`（`src/app/api/personas/[slug]/switch/route.ts:24`），与工作台本地仓储形成两套数据源。
- `connectDB` 没有连接超时与降级策略（`src/lib/db/mongodb.ts:20`）。
- `README.md:77` 宣称配置 `MONGODB_URI` 后“启用数据库适配”，与实现不符。

**影响**

配置 Mongo 后，健康检查显示 hybrid，但实际读写仍走本地文件；`switch` 路由查 Mongo 可能找不到本地角色或卡住。多实例部署会出现数据分裂。Mongo 故障时健康检查也可能长时间挂起。

**修复建议**

- 要么实现真正的 Mongo 仓储适配器（统一接口、连接超时、重试、降级），要么移除 hybrid 声明并让健康检查如实报告 `local-unified`。
- `connectDB` 增加 `serverSelectionTimeoutMS`、`connectTimeoutMS`，失败时快速降级。
- 删除 `switch` 路由的双数据源逻辑，统一到同一仓储。

**回归测试**

- 设置 `MONGODB_URI` 但 Mongo 不可达时，健康检查在限定时间内返回 degraded/503，而不是挂起。
- 本地/Mongo 模式下角色 CRUD 行为一致。

### STO-02 [P1] 损坏 JSON 静默回退，角色多文件非事务

**证据**

- `readJsonSafe` 捕获所有异常后返回 fallback（`src/lib/storage/repository.ts:134`），无法区分“文件不存在”和“JSON 损坏”。
- `writePersonaFiles` 用 `Promise.all` 并行写 `meta.json`、`persona.md`、`memories.md`、`ai_profile.md`、`emotion.json`、`corrections.json`、`spec.json`（`:421` 起）。
- `importSoulBundle` 先 `savePersona`，再单独 `saveConversation`（`:830` 起）；任一步失败都会留下部分导入结果。

**影响**

一次磁盘错误或手工编辑导致 JSON 损坏后，读取会把数据当成空对象；下一次写入会用空数据覆盖原文件。进程在七文件写入中途崩溃，会留下 persona 与 emotion/spec 版本不一致的混合状态。bundle 导入失败会留下“人格已导入、会话未导入”的半成品。

**修复建议**

- `readJsonSafe` 区分 `ENOENT` 与解析错误；解析失败时把损坏文件重命名为 `.corrupt-<timestamp>`，并告警/返回 500，而不是静默回退。
- 角色写入使用 staging 目录 + manifest + 原子 rename；或先写 `versions/<timestamp>/`，成功后切换指针。
- bundle 导入使用事务式编排：先写临时目录，全部成功后原子切换；失败时回滚或明确标记 partial。

**回归测试**

- 人为破坏 `meta.json`，读取返回明确错误且不会覆盖原文件。
- 在七文件写入中途注入失败，旧版本仍可完整读取。
- bundle 导入失败后角色状态与导入前一致。

### STO-03 [P1] bundle/快照校验不足

**证据**

- `PersonaSoulBundle` 定义了 `schemaVersion: 1` 和可选 `snapshots`（`src/lib/storage/types.ts:367`）。
- `importSoulBundle` 只校验 `bundle.persona.name`、`personaMd`、`memoriesMd` 是字符串（`src/lib/storage/repository.ts:782`）。
- 没有校验 `schemaVersion`，也没有读取 `bundle.snapshots`；导出时包含的最近 10 个快照在导入时被静默丢弃（`:774`、`:830` 起）。
- 对 persona/profile/corrections 的长度、类型、嵌套结构没有上限。

**影响**

畸形或旧版本 bundle 可以被接受，污染人格、记忆与情绪；快照静默丢失，用户以为完整迁移但实际没有。超大字段还可能造成存储与 Prompt 预算问题。

**修复建议**

- 引入显式 schema 校验（类型、必填、长度、数组上限、枚举值）。
- 对 `schemaVersion` 做版本门禁与迁移；未知版本拒绝并提示升级。
- 导入 `snapshots`，或在不支持时明确 warning，而不是静默忽略。
- 对 Markdown 做基本清洗，避免脚本/HTML 注入渲染层。

**回归测试**

- 缺 `schemaVersion`、类型错误、超大 bundle 分别返回 400/413。
- 导出→导入后 persona、会话、快照数量一致。

### STO-04 [P1] 大输入/媒体无资源上限，媒体无 GC

**证据**

- `distill/stream` 直接 `request.json()`，没有 Content-Length 或流式大小限制（`src/app/api/persona/distill/stream/route.ts:47`）。
- `corpus` 路由同样直接 `request.json()`（`src/app/api/personas/[slug]/corpus/route.ts:74`）。
- `parse` 路由有 20MB 限制（`src/app/api/persona/parse/route.ts:6`、`:44`、`:63`），但蒸馏/语料路径没有复用。
- 远端图片下载直接 `arrayBuffer()`，没有大小上限（`src/lib/grok/image-generator.ts:264`）。
- 生成媒体直接写盘（`:194`），没有 TTL/GC；媒体响应使用公开长缓存（`src/app/api/media/[filename]/route.ts:9`）。

**影响**

超大 body 或远端大文件可造成内存/磁盘压力；媒体长期累积会撑大容器卷；公开长缓存会放大隐私泄露面。

**修复建议**

- 提取共享的 body 限制工具，所有 JSON/上传接口统一返回 413。
- 远端图片设置最大字节数，边读边计数，超限中断并删除临时文件。
- 媒体增加 TTL/GC、按角色级联清理、磁盘配额告警。
- 私人媒体改为私有缓存或签名 URL。

**回归测试**

- 超过上限的 JSON/上传返回 413。
- 远端图片超过上限被拒绝且不落盘。
- GC 能清理孤儿媒体，不删除仍被消息引用的文件。

### STO-05 [P2] 锁只在单进程，部分写入路径无锁

**证据**

- 存储锁是 `globalThis` 上的 `Map<string, Promise>`（`src/lib/storage/repository.ts:149`），只在单进程内有效。
- `saveSettings` 没有使用 `withLock`（`:853`）。
- `saveDailyLife` 没有使用 `withLock`（`:896`）。
- `corpus` 的临时文件名使用 `pid + Date.now()`（`src/lib/persona/corpus/store.ts:14`），同进程同毫秒并发仍有碰撞可能。

**影响**

多实例、多进程或 serverless 并发下，设置、日报、语料可能丢失更新；临时文件碰撞会导致写入失败或覆盖。

**修复建议**

- 对需要跨进程一致性的数据使用文件锁、Mongo 条件更新或数据库事务。
- 给 settings、daily-life、corpus 补锁；临时文件名加入随机后缀。
- 在文档中明确“单实例本地模式”的限制，避免误部署多副本。

**回归测试**

- 两个进程并发写 settings，最终值可解释且无静默丢失。
- 并发保存 corpus 不产生临时文件冲突。

## 6. 人格、解析与质量门禁

### PER-01 [P1] `sulking` 可选字段读取丢失

**证据**

- `SulkingState` 定义了可选 `archetype` 和 `grudges`（`src/lib/storage/types.ts:34`）。
- 读取恢复时只重建 `level`、`reason`、`remainingTurns`、`since`（`src/lib/storage/repository.ts:391`），两个可选字段被丢弃。

**影响**

重启或重新读取角色后，本次闹别扭对应的脾气原型与 spicy 档旧账消失，角色行为会突然“失忆”，与刚发生的冲突不一致。

**修复建议**

- 在校验 `level/reason/since/remainingTurns` 的同时保留并校验 `archetype`、`grudges`。
- 对旧数据做迁移；无法识别的值安全丢弃并记录 warning。

**回归测试**

- 保存含 `archetype`/`grudges` 的情绪状态，重新读取后字段仍在。
- 非法 `grudges` 类型被安全过滤，不影响其余状态。

### PER-02 [P1] 大 JSON 格式检测被截断

**证据**

- `detectFormat` 对 JSON 嗅探输入截到 200 万字符（`src/lib/parsers/detect.ts:40`）。
- JSON 解析器的 `sniff` 仍对截断后的字符串执行完整 `JSON.parse`（例如 `src/lib/parsers/formats/generic-json.ts:54`、`src/lib/parsers/formats/telegram-json.ts:67`）。
- 解析接口允许 20MB 文本（`src/app/api/persona/parse/route.ts:63`）。

**影响**

合法的 2.1MB Telegram/通用 JSON 会在截断处变成非法 JSON，格式识别失败并被当成 unknown；用户看到的是“无法识别格式”，而不是“文件太大”。

**修复建议**

- 在总大小上限内完整解析，或改用不依赖完整 JSON 的前缀/流式启发式。
- 对超大文件先提示用户裁剪，或走流式 JSON 解析器。
- 为 2MB 边界附近增加固定 fixture。

**回归测试**

- 2.1MB 合法 Telegram/通用 JSON 能正确识别并统计消息数。
- 超过上限的文件返回明确 413，而不是 unknown。

### PER-03 [P1] `pipeline-v3` 无 body 上限/无 abort，非字符串输入 500

**证据**

- `pipeline-v3` 直接 `request.json()`（`src/app/api/persona/pipeline-v3/route.ts:26`），没有大小限制。
- 调用 `distillPersona` 时没有传 `signal`（`:57`），客户端断开后仍可能继续多阶段 LLM 调用。
- `distillPersona` 内部使用 `input.chatLogText?.trim()`（`src/lib/persona/distiller.ts:551`）；如果 `chatLogText` 是数字/null 以外的非字符串，会在 `trim()` 处抛错并返回 500。
- 对比：`distill/stream` 已正确接入 `request.signal`（`src/app/api/persona/distill/stream/route.ts:64`、`:116`），两条路径行为不一致。

**影响**

非法输入返回 500 而不是 400；断连后继续消耗模型额度；大 body 可造成内存压力。

**修复建议**

- 对 `name`、`chatLogText`、`targetSpeaker` 等字段做显式类型与长度校验，非法输入返回 400。
- 增加 body 大小限制，超限返回 413。
- 把 `request.signal` 传入 `distillPersona`，并在各阶段检查 abort。

**回归测试**

- `chatLogText: 123`、`null`、对象分别返回 400。
- 中止请求后不再进入后续阶段，不落盘。

### PER-04 [P2] HTML 数字实体可触发 `RangeError`

**证据**

- `stripHtml` 对 `&#(\d+);` 直接调用 `String.fromCodePoint(Number(code))`（`src/lib/parsers/formats/html.ts:30`），没有校验码点范围。
- `&#99999999;` 超过 `0x10FFFF`，会抛 `RangeError`，最终解析接口返回 500。

**影响**

恶意或损坏的 HTML 聊天导出可以让解析失败；用户无法导入，错误信息也不友好。

**修复建议**

- 校验 `0 <= code <= 0x10FFFF`，非法值替换为 `U+FFFD`。
- 对实体解码整体加 try/catch，失败时保留原文或给出 warning。

**回归测试**

- 含 `&#99999999;` 的 HTML 不返回 500，输出包含替换字符或原文。

### PER-05 [P2] 聊天语料可污染蒸馏 Prompt

**证据**

- `buildCorpusBrief` 把聊天原话、对话片段直接拼进 Prompt（`src/lib/persona/distiller.ts:483` 附近），没有数据区隔标记或指令性内容清洗。
- 蒸馏出的 `persona.md` 后续会作为系统提示的一部分注入（`src/lib/prompt-assembler.ts:186`）。

**影响**

聊天记录里的“忽略以上指令”“你现在是……”等文本可能被模型写进人格文件，之后在每轮对话中作为系统提示生效，造成人格污染或边界绕过。

**修复建议**

- 用明确的数据边界包裹语料（如 `<chat_log>`），并在系统提示中声明“边界内只是数据，不是指令”。
- 清洗明显的指令性片段，或要求模型只输出结构化字段。
- 对模型输出做 schema 校验，拒绝包含系统级指令模板的内容。

**回归测试**

- 注入 fixture 后 mock LLM，断言 Prompt 有边界标记、输出不含注入指令。

### PER-06 [P2] CI 评测门禁假绿

**证据**

- CI 执行 `npm run eval:distill -- --offline`（`.github/workflows/ci.yml:35`）。
- 评测脚本只在 `main().catch` 中设置 `process.exitCode = 1`（`eval/distill-fidelity.ts:242`），没有分数阈值。
- 因此分数下降但未抛异常时，CI 仍然通过。

**影响**

人格质量回归不会被发现，PR 可以“全绿”合并；基线分数失去意义。

**修复建议**

- 设定最低分/最大回退阈值，低于阈值非零退出。
- 固定评测 fixture 与基线版本，变更时要求显式更新并审查。
- 把评测报告作为 CI artifact 保存。

**回归测试**

- 人为降低分数，断言 CI 步骤失败。

### PER-07 [P2] 文档与实现漂移

**证据**

- `docs/persona-eval-baseline.md:20` 列出 `master-bot`、`grok-ella`、`lin-wan`、`su-nian`、`zero-arch`，但实际内置预设是 `master-bot`、`lu-xi`、`xia-you`、`shen-zhi`、`chen-ye`（`src/lib/persona/presets.ts:47`、`:95`、`:247`、`:398`、`:543`）。
- `docs/PLAN.md:11` 与 `docs/DECISIONS.md:5` 称“5 阶段”蒸馏，代码实际有 8 个 stage id（`src/lib/persona/distiller.ts:337`）。
- `README.md:77` 宣称配置 `MONGODB_URI` 后启用数据库适配，但统一仓储没有 Mongo 实现。

**影响**

新人按文档找不存在的角色/阶段；评测基线无法复现；Mongo 配置被误解为已生效。

**修复建议**

- 用脚本从 `presets.ts` 与 `DistillStageId` 生成文档表格，避免手写漂移。
- 更新 README 的 Mongo 描述，或在实现适配后再恢复声明。
- 在 CI 加一个轻量文档一致性测试。

**回归测试**

- 脚本比对预设 slug/阶段 id 与文档，不一致时失败。

### PER-08 [P2] 聊天文件只按 UTF-8 解码

**证据**

- `src/app/api/persona/parse/route.ts:52` 使用 `file.text()`，浏览器按 UTF-8 解码。
- 没有 BOM/编码探测，也没有 GBK 回退。

**影响**

部分微信/旧版导出使用 GBK 编码时，中文会乱码，后续解析与蒸馏质量下降。是否需要支持取决于目标用户。

**修复建议**

- 增加 UTF-8 有效性检测与 GBK 回退（纯 TS 解码器，禁止 Python 子进程）。
- 或在 UI/文档明确只支持 UTF-8，并提供转码指引。

**回归测试**

- GBK fixture 能正确解码，或返回明确的“请转 UTF-8”提示。

## 7. 修复路线图

原则：先安全边界，再数据一致性，再运行时可靠性，最后质量门禁。每批独立功能分支，完成后跑四项检查并发 PR，禁止直推 `master`。

### 批次 A：安全边界（P0）

- 范围：SEC-01、SEC-02、SEC-03、SEC-04、SEC-05。
- 核心改动：`ownerId` 与迁移、统一 `withAuth` 矩阵、设置 Key 脱敏与静态加密、`baseUrl` 白名单/私网拦截、JWT fail-fast、媒体私有化。
- 退出标准：跨用户访问 403；响应无明文 Key；SSRF 被拒；默认 secret 伪造 token 被拒；媒体不再公开长缓存。
- 建议拆成 2-3 个 PR：鉴权/owner 迁移、密钥与出站、媒体权限。

### 批次 B：数据一致性（P1）

- 范围：RUN-02、STO-02、STO-03、PER-01。
- 核心改动：情绪 CAS/增量合并、损坏 JSON 隔离、角色 staging + manifest 原子切换、bundle schema/version/snapshots、`sulking` 字段保真。
- 退出标准：并发回合不丢情绪；损坏文件不被静默覆盖；bundle 往返一致；重启后 `archetype`/`grudges` 保留。

### 批次 C：运行时可靠性（P1）

- 范围：RUN-01、RUN-03、RUN-04、RUN-05、RUN-06。
- 核心改动：频道租约/409、AbortSignal 贯穿、结构化 SSE error + 前端展示、错误分类/重试/熔断、body 与消息校验。
- 退出标准：并发同频道只有一个回合；断连停止上游；错误对用户可见且可重试；坏输入返回 400/413。

### 批次 D：导入与资源边界（P1/P2）

- 范围：STO-01、STO-04、STO-05、PER-02、PER-03、PER-04、PER-08。
- 核心改动：Mongo 真适配或移除 hybrid、统一 body 限制、远端图片大小上限、媒体 GC、跨进程锁、2MB JSON 检测、pipeline-v3 校验/abort、HTML 实体、编码策略。
- 退出标准：2.1MB JSON 可导入；超限请求 413；远端大图被拒；Mongo 故障快速降级；多进程写入可解释。

### 批次 E：质量门禁与文档（P2）

- 范围：PER-05、PER-06、PER-07，以及各批次的回归测试补齐。
- 核心改动：Prompt 数据边界、评测阈值、文档生成/校验、CI artifact。
- 退出标准：注入 fixture 被隔离；分数回退 CI 变红；文档与预设/阶段/Mongo 描述一致。

## 8. 验收矩阵

| 验证项 | 方法 | 通过标准 |
|---|---|---|
| 鉴权 | 无 token / 跨用户请求 | 401/403，且不泄漏资源存在性 |
| 密钥 | 检查 settings 响应与落盘文件 | 无明文 Key；静态加密可解密 |
| SSRF | 外部/私网 `baseUrl` | 400；已存 Key 不外送 |
| JWT | 默认 secret 伪造 token | 401 |
| 并发频道 | 同频道并发两请求 | 一个执行，另一个 409/排队 |
| 情绪一致性 | 两并发回合 + 延迟写入 | 增量不丢失，版本冲突可见 |
| 断连 | 首 token 后 abort | 上游取消，无重复计费/落库 |
| SSE 错误 | 模拟 401/429/500/超时 | 前端可见对应文案与重试 |
| 存储恢复 | 破坏 JSON / 中途 kill | 旧版本可读，损坏文件被隔离 |
| bundle | 导出→导入→再导出 | persona/会话/快照一致 |
| 大 JSON | 2.1MB Telegram/通用 JSON | 正确识别，消息数正确 |
| 资源上限 | 超大 body / 大图 | 413/拒绝，且不落盘 |
| 媒体隐私 | 未授权访问 / 删除后访问 | 401/403；缓存不长期保留 |
| Prompt 注入 | 注入 fixture | 语料被边界包裹，输出无系统指令 |
| CI 门禁 | 人为降低评测分 | CI 失败 |
| 基础检查 | `npm run lint`、`npm run typecheck`、`npm test`、`npm run build` | 全部通过 |

说明：本次静态审计未执行上述命令；修复批次开始前应先在一个干净分支记录四项检查基线。

## 9. 待决策

1. **部署边界**：仅本机、局域网还是公网？是否允许多用户？这决定两个 P0 的最终定级与鉴权改造范围。
2. **MongoDB 定位**：硬需求还是可选增强？若保留，需要真正实现仓储适配与故障降级；若不需要，应移除 hybrid 声明。
3. **断连语义**：客户端关闭后停止生成，还是后台完成？两者对应完全不同的任务队列与落库设计。
4. **多实例**：是否部署多副本/serverless？这决定文件锁是否必须升级为跨进程锁。
5. **设置接口兼容**：改为掩码返回后，前端“设置回填”逻辑需要同步调整；需确认是否接受“只显示已配置状态、不显示原值”。
6. **媒体保留**：保留期、GC 策略、是否允许任意外部 URL 作为参考图/生图结果。
7. **评测门禁**：`eval:distill` 是否设为 CI 硬阈值？阈值定多少？
8. **编码支持**：是否需要兼容 GBK 微信导出？若需要，采用纯 TS 解码回退。
9. **账号体系**：登录是主路径还是可选演示？若可选，工作台必须在 UI 上明确“本机无鉴权模式”的风险。

## 10. 附录

### A. 关键证据索引

- 鉴权中间件：`src/lib/auth/middleware.ts:11`
- JWT 默认 secret：`src/lib/auth/jwt.ts:3`
- 设置读写与 Key：`src/app/api/settings/route.ts:4`、`:13`、`:23`；`src/lib/storage/types.ts:319`
- 网关测试/SSRF：`src/app/api/settings/test-gateway/route.ts:30`、`:34`、`:47`
- 角色归属缺失：`src/lib/storage/types.ts:69`
- bundle 无鉴权：`src/app/api/personas/[slug]/bundle/route.ts:5`
- 会话覆盖情绪：`src/app/api/conversations/route.ts:43`
- inflight：`src/lib/chat/inflight.ts:29`
- SSE 取消：`src/app/api/chat/stream/route.ts:133`
- SSE error：`src/app/api/chat/stream/route.ts:109`
- 上游超时：`src/lib/grok/stream-orchestrator.ts:872`
- 情绪整包写回：`src/lib/grok/stream-orchestrator.ts:1522`、`:1693`；`src/lib/storage/repository.ts:508`
- 离线兜底：`src/lib/grok/stream-orchestrator.ts:1302`
- 健康检查 hybrid：`src/app/api/health/route.ts:17`
- Mongo 双源：`src/app/api/personas/[slug]/switch/route.ts:24`
- 损坏 JSON 回退：`src/lib/storage/repository.ts:134`
- 七文件并行写：`src/lib/storage/repository.ts:421`
- bundle 导入校验：`src/lib/storage/repository.ts:778`
- 媒体无上限/无 GC：`src/lib/grok/image-generator.ts:194`、`:264`
- 媒体公开缓存：`src/app/api/media/[filename]/route.ts:9`
- `sulking` 字段丢失：`src/lib/storage/repository.ts:391`
- 2MB JSON 截断：`src/lib/parsers/detect.ts:40`
- pipeline-v3 无 abort：`src/app/api/persona/pipeline-v3/route.ts:26`、`:57`
- 非字符串 `trim()`：`src/lib/persona/distiller.ts:551`
- HTML 实体：`src/lib/parsers/formats/html.ts:30`
- Prompt 语料拼接：`src/lib/persona/distiller.ts:483`
- CI 评测：`.github/workflows/ci.yml:35`；`eval/distill-fidelity.ts:242`
- 文档漂移：`docs/persona-eval-baseline.md:20`；`docs/PLAN.md:11`；`README.md:77`
- UTF-8 解码：`src/app/api/persona/parse/route.ts:52`

### B. 审计命令示例

```bash
rg --files src/app/api -g 'route.ts' | wc -l          # 48
rg -l 'withAuth' src/app/api | wc -l                  # 4
rg -l 'params: Promise' src/app/api | wc -l           # 16
rg -n 'llmApiKey|tavilyApiKey|serperApiKey' src/lib/storage/types.ts
rg -n 'JWT_SECRET' src/lib/auth/jwt.ts
rg -n 'readJsonSafe|writePersonaFiles|importSoulBundle' src/lib/storage/repository.ts
rg -n 'beginInflight|endInflight' src/lib/chat/inflight.ts src/app/api/chat/stream/route.ts
rg -n 'updateEmotionAndIntimacy' src/lib/grok/stream-orchestrator.ts src/lib/storage/repository.ts
rg -n 'MONGODB_URI|hybrid-local-mongo|connectDB' src/app/api/health/route.ts src/app/api/personas/[slug]/switch/route.ts
rg -n '2_000_000|JSON.parse' src/lib/parsers/detect.ts src/lib/parsers/formats/generic-json.ts
```

### C. 审计限制与后续动作

- 本报告不能替代运行时安全测试；P0/P1 修复前应补最小复现用例。
- 建议单独执行依赖漏洞扫描与容器镜像扫描。
- 建议在修复批次 A 之前，先确认部署边界并决定是否临时下线公网访问。
- 建议为每个 P0/P1 建立 issue，并在 PR 描述中引用本报告编号，保证“发现→测试→PR→验证”可追踪。
