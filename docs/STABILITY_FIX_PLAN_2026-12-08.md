# PersonaBot v2.0 稳固性修复并行执行计划

- 关联审计报告：`docs/STABILITY_AUDIT_2026-12-08.md`（共 24 项发现：2 P0、13 P1、9 P2）
- 执行分支：`fix/stability-audit-hardening`
- 协同策略：**1 主控 + 4 个 Antigravity 子 Agent 文件级零重叠并行推进**，最后由主控统一执行 `lint` / `typecheck` / `test` / `eval:distill` / `build` 全量门禁。

## 1. 设计原则与硬约束

1. **零配置开箱即用**：保留本地无 `MONGODB_URI` / 无 `LLM_API_KEY` / 无登录态时的单用户本地工作台体验，不因引入鉴权或加密导致本地默认模式 500 或现有测试大面积崩溃；当 `PERSONABOT_REQUIRE_AUTH=true`、生产环境或请求携带 Bearer token 时严格执行鉴权与 owner 隔离。
2. **文件所有权严格互斥**：4 个并行 Agent 的改动集合无交集，共享基础模块（`src/lib/auth/crypto.ts`、`src/lib/http/body-limit.ts`）由主控预先落盘并冻结签名。
3. **工程铁律**：纯 TypeScript（零 Python 子进程）、Next.js 16 `await params` 合规、绝不回显或提交明文密钥、所有 P0/P1 修复均配套 Vitest 回归测试。

## 2. 并行 Agent 分工与文件边界

| Agent | 职责域 | 覆盖编号 | 独占文件范围 | 回归测试 |
|---|---|---|---|---|
| **Agent 1: Security & Gateway** | 鉴权边界、密钥脱敏、SSRF 防护、JWT fail-fast、媒体私有缓存、Mongo 降级与健康检查 | `SEC-01`（守卫）、`SEC-02`、`SEC-03`、`SEC-04`、`STO-01` | `src/lib/auth/jwt.ts`、`src/lib/auth/middleware.ts`、`src/lib/security/url-guard.ts`、`src/app/api/settings/route.ts`、`src/app/api/settings/test-gateway/route.ts`、`src/app/api/media/[filename]/route.ts`、`src/app/api/health/route.ts`、`src/app/api/personas/[slug]/switch/route.ts`、`src/lib/db/mongodb.ts`、`src/components/settings/*` | `tests/security-hardening.test.ts` |
| **Agent 2: Storage & Consistency** | 损坏 JSON 隔离、多文件原子写、bundle schema/快照导入、情绪锁内增量合并、`sulking` 字段保真、settings/daily-life 锁与加密落盘、`ownerId` 数据模型 | `SEC-01`（模型）、`SEC-05`、`RUN-02`（仓储侧）、`STO-02`、`STO-03`、`STO-05`、`PER-01` | `src/lib/storage/types.ts`、`src/lib/storage/repository.ts`、`src/lib/persona/corpus/store.ts`、`src/app/api/conversations/route.ts`、`src/app/api/personas/[slug]/bundle/route.ts` | `tests/storage-consistency-hardening.test.ts` |
| **Agent 3: Runtime & SSE** | 同频道租约/409 互斥、`AbortSignal` 贯穿与取消上游、结构化 SSE `error` 契约与前端消费、上游错误分类/退避重试/Key 统一、stream body 校验 | `RUN-01`、`RUN-02`（编排侧）、`RUN-03`、`RUN-04`、`RUN-05`、`RUN-06` | `src/lib/chat/inflight.ts`、`src/app/api/chat/stream/route.ts`、`src/lib/grok/stream-orchestrator.ts`、`src/lib/grok/deep-search.ts`、`src/components/workspace/GrokWorkspace.tsx` | `tests/runtime-sse-hardening.test.ts` |
| **Agent 4: Parsers, Distill, Media & CI** | >2MB JSON 格式识别、`pipeline-v3` 校验/limit/abort、HTML 实体防 `RangeError`、GBK 纯 TS 回退、远端图片上限与孤儿媒体 GC、Prompt 语料边界隔离、CI 评测阈值硬门禁、文档同步 | `STO-04`、`PER-02`、`PER-03`、`PER-04`、`PER-05`、`PER-06`、`PER-07`、`PER-08` | `src/lib/parsers/detect.ts`、`src/lib/parsers/formats/html.ts`、`src/app/api/persona/parse/route.ts`、`src/app/api/persona/pipeline-v3/route.ts`、`src/app/api/persona/distill/stream/route.ts`、`src/app/api/personas/[slug]/corpus/route.ts`、`src/lib/persona/distiller.ts`、`src/lib/grok/image-generator.ts`、`eval/distill-fidelity.ts`、`docs/persona-eval-baseline.md`、`docs/PLAN.md`、`docs/DECISIONS.md`、`README.md` | `tests/parsers-distill-hardening.test.ts` |

## 3. 集成验收门禁（主控执行）

1. `npm run lint` — 零报错
2. `npm run typecheck` — TypeScript 严格通过
3. `npm test` — 全量 Vitest 套件（原有 89 个 + 新增 4 个专项回归套件）全绿
4. `npm run eval:distill -- --offline` — 离线蒸馏评测达到最低分门禁
5. `npm run build` — Next.js 16 生产构建通过
