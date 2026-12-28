# 体验打磨实施计划（第 2~6 步）

> 日期：2026-11-24 · 承接 [总体计划](./2026-11-24-ui-polish-and-product-quality-plan.md)
> 第 1 步（报错可见化、网关诊断、预览清洗、手机端可用、lint 清零）已在 #16 完成
> 已确认的方向：**以现有浅色极简风为准统一全站 · 旧页面改版保留 · 手机端和桌面一样好用**
> 每个 PR 从最新 master 切出（#16 合并后开始），本地 lint / typecheck / test / build 全绿后提交

---

## 0. 现状盘点（数据）

| 项 | 现状 | 问题 |
|----|------|------|
| 硬编码十六进制颜色 | 约 **560 处**，集中在 `IntakeWizard`(79)、`models/page`(48)、`ChatWindow`(47)、`persona/[slug]`(44)、`RegisterForm`(43)、`Navbar`(31)、`LoginForm`(28)、`RightInspector`(25) | 深色模式失效、改版要逐个改 |
| Tailwind 原生色板 | `emerald / rose / sky / amber` 共 100+ 处 | 与品牌色不统一，深浅色各写一套 |
| 圆角 | 15 种写法（`rounded-xl` 110、`rounded-2xl` 64、`rounded-[13px]`/`[14px]`/`[18px]`/`[20px]`/`[22px]`…） | 视觉不齐 |
| 字号 | 13 种像素值（`10px`/`10.5px`/`11px`/`11.5px`/`12px`/`12.5px`/`13px`/`13.5px`…） | 层级不清，小字过多 |
| 按钮 | 约 150 个 `<button>` 各自写样式，`RightInspector` 26 个、`ChatStage` 19 个 | 同类按钮长得不一样 |
| 弹窗 | 9 个组件各自实现遮罩 / 关闭 / 动画（Settings、CreateBot、AvatarPicker、CommandPalette、Import、PageArtifactCard…） | Esc、点遮罩、焦点、手机适配各不相同 |
| 已无人引用的旧组件 | `IntakeWizard`、`ChatWindow`、`Navbar`、`ChatList`、`MessageItem`、`PersonaSwitcher`、`PersonaCard`、`GlassCard`、`WeChatButton`，以及只被它们使用的 `ChatHeader`、`WeChatInput`、`WeChatBubble`、`WeChatAvatar` | 占体积、误导维护 |
| 仍在使用的旧风格页面 | 登录 / 注册、管理后台（含邀请码）、旧角色详情 `/persona/[slug]`（用 `SkillPanel`、`ImportModal`）、`/models` 价格表（只被已废弃的 `Navbar` 链接） | 微信绿风格，与工作台割裂 |

---

## PR 2 · `feat/design-tokens-and-primitives` —— 设计变量与基础组件 · M

**目标**：建立「一处改、全站生效」的地基，并让工作台先用上。

### 2.1 设计变量（`src/app/globals.css`）
- [ ] 在 `:root` / `[data-theme="dark"]` 补全语义变量（已有的 `--bg-*`、`--text-*` 保留）：
  - 表面：`--surface-base / --surface-raised / --surface-sunken / --surface-overlay`
  - 文字：`--text-primary / secondary / muted / inverse`
  - 边框：`--border-subtle / --border-strong / --border-focus`
  - 品牌：`--brand`（沿用现在的青绿 `#18a999`）、`--brand-hover`、`--brand-soft`
  - 语义：`--color-success / info / warning / danger` + 对应 `-soft`（淡底色）
- [ ] 用 Tailwind v4 的 `@theme inline` 把变量注册成工具类，之后可以直接写 `bg-surface-raised`、`text-muted`、`border-subtle`、`bg-brand`，自动适配深浅色
- [ ] 圆角收敛为 5 级：`--radius-sm 8 / md 12 / lg 18 / xl 24 / full`
- [ ] 字号收敛为 7 级：`11 / 12 / 13 / 14 / 16 / 20 / 28`，配套行高；**正文最小 12px**，11px 只用于时间戳 / 角标
- [ ] 阴影 3 级：`--shadow-flat / raised / overlay`（合并现有 `card-shadow`、`pill-shadow`、`active-row-shadow`）
- [ ] 动效：沿用第 1 步加的 `--motion-fast/base/slow`、`--ease-standard/emphasized`，补 `--ease-spring`

### 2.2 基础组件（新目录 `src/components/primitives/`）
| 组件 | 要点 |
|------|------|
| `Button` | 变体 `primary / secondary / ghost / danger`，尺寸 `sm / md / lg`，`loading` 状态、`iconLeft`；按下轻微缩放 0.97 |
| `IconButton` | 必须传 `label`（作无障碍名称 + 悬停提示），尺寸统一 32 / 36 |
| `Chip` | 可选中 / 可关闭，用于模式、标签、快捷选项 |
| `Card` | `flat / raised` 两种，统一内边距与圆角 |
| `Modal` | 统一遮罩、Esc 关闭、点遮罩关闭、焦点锁定与关闭后焦点归还、滚动锁定；**宽度 < 640 自动变底部弹层** |
| `Sheet` | 左 / 右 / 底三个方向的抽屉，复用第 1 步的抽屉动画 |
| `Tooltip` | 悬停 400ms 出现，触屏不出现 |
| `Skeleton` | 行 / 圆 / 卡片三种形状，带微光动画 |
| `Field` | 标签 + 输入框 / 多行 / 下拉 + 说明 + 错误提示，统一聚焦样式 |
- [ ] 把第 1 步的 `FeedbackProvider` 内部改用 `Modal` 与 `Button`，删掉重复样式

### 2.3 工作台换用
- [ ] `LeftSidebar`、`ChatStage`、`GrokComposer`、`RightInspector`、`GrowthLogPanel`、`CommandPalette`、`CreateBotModal`、`AvatarPickerModal`、`SettingsModal`、`PageArtifactCard`：
  - 硬编码颜色 → 语义变量（目标：工作台目录内 **0 处品牌色硬编码**，吉祥物配色除外）
  - `emerald / rose / sky / amber` → `success / danger / info / warning`
  - 按钮、弹窗、输入框换成基础组件
  - 圆角、字号对齐到新刻度

### 验收
- `grep` 工作台目录：除吉祥物调色板外没有十六进制颜色；没有 `emerald-/rose-/sky-/amber-`
- 深 / 浅色各截图一张，所有面板颜色正确、对比度达标
- 所有弹窗：Esc、点遮罩、Tab 焦点循环、关闭后焦点回到触发按钮
- 新增单测：`Modal` 焦点与关闭逻辑（用现有 Vitest，不新增依赖时以纯函数形式测试焦点工具）

---

## PR 3 · `refactor/unify-secondary-pages` —— 其他页面统一视觉 · M

**目标**：所有页面看起来是同一个产品。

### 3.1 清理无人引用的旧组件（删除前再全局搜索一次确认）
- [ ] 删除：`IntakeWizard`、`ChatWindow`、`layout/Navbar`、`chat/ChatList`、`chat/MessageItem`、`chat/ChatHeader`、`persona/PersonaSwitcher`、`persona/PersonaCard`、`ui/GlassCard`、`ui/WeChatButton`、`ui/WeChatInput`、`ui/WeChatBubble`、`ui/WeChatAvatar`

### 3.2 页面改版
| 页面 | 改法 |
|------|------|
| 角色广场 `/gallery` | 卡片网格（桌面 3 列 / 平板 2 列 / 手机 1 列），吉祥物头像替代 emoji，主操作「进入对话」+ 次操作菜单（导出 / 删除）；标题改为「角色广场」 |
| 蒸馏工作室 `/create`（`PersonaStudio`） | 步骤条 + 每步一屏；导入聊天记录区域支持拖拽；蒸馏过程用阶段进度而不是长文本；标题改为「创建角色」 |
| 设置 `/settings`（`SettingsModal`） | 分组为「对话模型 / 生图模型 / 联网搜索 / 外观」，每组一张卡片；预设选择用 `Chip`；连接状态用统一的状态徽标 |
| 登录 / 注册 | 居中卡片，品牌色按钮，错误提示用 `Field` 的错误样式；保留邀请码字段 |
| 管理后台 / 邀请码 | 表格改为列表卡片（手机友好），复制 / 删除走统一按钮与确认弹窗 |
| 旧角色详情 `/persona/[slug]` | 改为跳转到工作台并自动打开该角色的右侧面板（内容已全部覆盖）；`SkillPanel` 随之删除 |
| 模型价格表 `/models` | 视觉统一后，从设置页「对话模型」卡片底部链接过去；价格数据标注「仅供参考 · 更新日期」 |

### 3.3 文案
- [ ] 标题去掉中英混排括号和多余 emoji（如「角色引力场广场 (Persona Gravity Gallery)」→「角色广场」，「本地网关、生图表情包与模型设置舱」→「设置」）
- [ ] 统一用词：「角色」（不混用 Bot / Persona）、「对话」（不混用频道 / 会话）、「记忆」「成长日志」
- [ ] 所有空状态、错误提示都写清「发生了什么 + 下一步」

### 验收
- `grep -r "#07C160\|#06AD56\|#353535" src` 为 0
- 全部 11 个页面在 375 / 1440 两个宽度、深浅两种主题下截图检查
- 构建体积不增加（删除旧组件后应下降）

---

## PR 4 · `feat/motion-system` —— 动效体系 · M

**原则**：只在「消息来了 / 状态变了 / 位置变了」时动；小元素 140ms、面板 300ms、上限 400ms；只动 `transform` 与 `opacity`；不引入动画库。

### 4.1 基础设施
- [ ] `src/lib/motion/flip.ts`：FLIP 小工具（记录位置 → 更新 → 反向位移 → 过渡回 0），用于列表重排
- [ ] `useReducedMotion()` hook：开启「减少动态效果」时所有动效降级为淡入或直接切换
- [ ] 动效时长 / 缓动一律引用 CSS 变量，清理组件里散落的 `duration-300`、`transition-all`

### 4.2 关键时刻
| # | 时刻 | 实现 |
|---|------|------|
| M1 | 角色回复 | 打字指示器原位过渡成第一条气泡；多条气泡按 60ms 依次弹入（`animation-delay` 递增） |
| M2 | 发送消息 | 用户气泡从输入框位置上移淡入（乐观显示），输入框高度平滑回落 |
| M3 | 切换角色 | 聊天区 120ms 淡出 → 加载 → 淡入；顶部角色胶囊里名字与吉祥物交叉淡入 |
| M4 | 侧栏选中项 | 高亮背景块用 FLIP 平滑滑到新选中项 |
| M5 | 侧栏排序变化 | 收到新消息的角色用 FLIP 平滑移到顶部（超过 50 项时关闭） |
| M6 | 弹窗 / 菜单 | 从触发按钮方向展开（`transform-origin` 跟随触发点），关闭时反向收起 |
| M7 | 右侧面板标签 | 选中下划线滑动；内容区左右轻微位移淡入 |
| M8 | 图片 / 表情包 | 先显示模糊占位，加载完成后清晰化（blur-up） |
| M9 | 好感度变化 | 心形旁浮出「+1 / −2」并上飘消失；情绪雷达数值平滑过渡 |
| M10 | 成长日志 | 规则在分组间移动时用 FLIP 过渡，转正时短暂高亮 |
| M11 | 滚动到底按钮 | 有新消息时显示未读数并轻跳一次 |
| M12 | 吉祥物 | 现有呼吸 / 眨眼 / 工作动画保留，只把时长接入变量，并在后台标签页暂停 |

### 验收
- 录屏检查 M1~M12；Chrome Performance 面板中滚动、输入、流式回复期间无长任务、无掉帧
- 系统开启「减少动态效果」后：无位移动画，只剩淡入淡出
- 组件中不再出现 `transition-all`

---

## PR 5 · `feat/responsive-layout` —— 完整响应式 · M

第 1 步只做了「能用」，这一步做到「和桌面一样好用」。

### 5.1 断点与布局
| 宽度 | 布局 |
|------|------|
| ≥ 1280 | 三栏：侧栏 268 + 聊天（内容最大 720 居中）+ 右侧面板 320 常驻 |
| 1024~1279 | 侧栏 + 聊天；右侧面板为覆盖抽屉 |
| 768~1023 | 侧栏收成 72px 图标栏（头像 + 未读点），悬停 / 点击展开；右侧面板抽屉 |
| < 768 | 单栏；侧栏左抽屉，右侧面板改为**底部弹层**（可拖到半屏 / 全屏） |

### 5.2 手机端细节
- [ ] 输入框贴底，适配 iOS 安全区（`env(safe-area-inset-bottom)`）与软键盘弹起（`visualViewport` 调整高度，消息列表保持在底部）
- [ ] 手势：左缘右滑打开侧栏，抽屉内左滑关闭；底部弹层下拉关闭
- [ ] 气泡最大宽度 85%；图片 / 页面卡片宽度自适应；代码块横向滚动不撑破布局
- [ ] 触控目标 ≥ 44px；长按气泡 = 桌面右键（打开「不像 TA」纠偏卡片）
- [ ] 顶部栏：手机上只保留「菜单 / 角色名 / 更多」，「新对话」「分享」收进更多菜单
- [ ] 动态视口高度（`100dvh`），避免地址栏伸缩导致跳动

### 5.3 其他页面
- [ ] 广场、创建、设置、登录、管理页在 375 宽度下单列排版，弹窗变底部弹层（由 `Modal` 自动处理）

### 验收
- 375 / 390 / 768 / 1024 / 1280 / 1440 六个宽度截图逐一检查
- 手机尺寸下走完：打开侧栏 → 切换角色 → 发消息 → 长按纠偏 → 打开右侧面板 → 看成长日志 → 关闭
- 软键盘弹起时输入框和最后一条消息都可见

---

## PR 6 · `feat/ux-details` —— 细节体验与质量保障 · M

### 6.1 加载与空状态
- [ ] 切换角色、加载历史、加载成长日志时显示骨架屏（`Skeleton`），不再空白或只显示「正在加载…」
- [ ] 新角色第一次对话：显示 3 个按角色性格生成的开场建议，点一下直接发送
- [ ] 没有记忆 / 没有成长记录 / 没有快照时：说明这是什么 + 怎么产生

### 6.2 失败与恢复
- [ ] 发送失败的消息气泡标红并显示「重试」，原文不丢（目前只有提示条）
- [ ] 每个角色的输入草稿刷新页面后保留（现在只在内存里）
- [ ] 网络恢复后自动重新加载失败的区域（监听 `online` 事件）

### 6.3 键盘与无障碍
- [ ] 快捷键速查面板（按 `?` 打开）：`⌘K` 搜索、`⌘N` 新对话、`⌘⇧I` 面板、`Esc` 关闭
- [ ] 所有图标按钮有可读标签；焦点框统一使用 `--border-focus`，键盘操作可见
- [ ] 深色模式文字对比度达到 WCAG AA（正文 ≥ 4.5:1）
- [ ] 消息列表使用 `role="log"` + `aria-live`，读屏能听到新回复

### 6.4 微交互
- [ ] 复制、保存、导出等操作统一给出提示条反馈
- [ ] 右键 / 长按菜单统一样式（复用 `Modal` 的小尺寸变体）
- [ ] 分享：复制链接后按钮短暂变为「已复制」（已有），手机上优先调用系统分享

### 6.5 质量保障
- [ ] 走查清单写进 `docs/qa-checklist.md`：断网、网关关闭、接口 500、超长文本、超长角色名、无头像、20+ 角色、200 条消息、深色模式、减少动态效果
- [ ] 每个 PR 描述附桌面 / 手机 / 深色三张截图
- [ ] 用浏览器自带的 Lighthouse 检查无障碍与性能（不新增依赖），无障碍分 ≥ 95

### 验收
- 走查清单全部通过
- Lighthouse 无障碍 ≥ 95；首页可交互时间不劣化

---

## 排期与依赖

```
#16 第1步 ──► PR2 设计变量与组件 ──► PR3 页面统一 ──┬─► PR4 动效
                                                  ├─► PR5 响应式
                                                  └─► PR6 细节体验
```

| PR | 依赖 | 规模 | 预计 |
|----|------|------|------|
| PR2 | #16 | M | 1.5 天 |
| PR3 | PR2 | M | 1.5 天 |
| PR4 | PR2（与 PR3 改动文件不同时可并行） | M | 1 天 |
| PR5 | PR2 | M | 1.5 天 |
| PR6 | PR2、PR5 | M | 1.5 天 |

> PR4 / PR5 / PR6 都会改 `ChatStage`、`GrokWorkspace`，为避免冲突按顺序做，不并行开发。

## 风险与对策

| 风险 | 对策 |
|------|------|
| 大面积换样式引入视觉回归 | 先换变量、后改结构；每个 PR 附多尺寸 / 深浅色截图 |
| 删除旧组件误删仍在用的入口 | 删除前全局搜索 import 与路由链接；`/persona/[slug]` 先重定向保留一个版本 |
| 动效影响性能 | 只动 transform / opacity；长列表关闭重排动画；后台标签页暂停吉祥物动画 |
| Turbopack 开发缓存不刷新样式 | 改 `globals.css` 后若不生效，删除 `.next/dev` 重启（已在第 1 步遇到） |
| 实机验证误改真实数据 | 统一用 `PERSONABOT_DATA_ROOT` 指向数据副本启动开发服务器 |
