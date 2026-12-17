# 前端分层架构（Feature-based / Feature-Sliced Design）

> **硬性门禁条款**见 [`AGENTS.md`](../AGENTS.md) §2.10；决策见 [ADR-0003](adr/0003-frontend-feature-sliced-architecture.md)。
> 本文件是**按需详规层**，承接各层职责、切片与段、目录映射、命名与迁移顺序；与 `AGENTS.md` 冲突时以 `AGENTS.md` 与事实源为准。
> 适用范围：`web/src/**` 全部前端代码。

## 1. 为什么

`pages/AiPanel.tsx` 单文件 1543 行，把 MCP / Skills 两个独立子系统的状态、用例生成状态机、会话流式逻辑、4 个 Modal 与 3 个 Tab 的 JSX 全部熔在一个组件里；数据访问是内联 `http.get/post`，轮询、落库、切项目重置写在组件体内。

根因不是「行数多」，而是**没有分层**：界面、业务交互、数据实体、基础设施之间没有边界，任何改动都要在上帝文件里做，无法单测、无法复用、无法并行。FSD 用「按业务域切分 + 依赖单向」把这类问题从结构上根除。

## 2. 五层（自上而下）

依赖只能**向下**：上层可以 import 下层，下层**禁止** import 上层。

| 层 | 职责 | 可依赖（只能向下） | 典型内容 |
|---|---|---|---|
| `app/` | 应用入口：路由、Provider、全局样式、全局会话 store、错误边界 | 全部下层 | `main.tsx`、路由树、`AntApp` 包装、`store`（全局会话/项目上下文） |
| `pages/` | 路由级页面：**组装** widgets/features 完成一个路由视图，只做装配 | `widgets` `features` `entities` `shared` | 每个路由一个切片，如 `pages/ai`、`pages/cases` |
| `widgets/` | 可复用的大块界面：跨页面或页面内的复合区块 | `features` `entities` `shared` | 布局壳 `app-layout`、侧栏、产物面板 |
| `features/` | 用户可感知的**一个业务交互/流程** | `entities` `shared` | 发起 AI 对话、生成用例、管理 MCP、管理 Skill |
| `entities/` | 业务实体：数据模型 + 该实体的 API + 最小展示 | `shared` | 工作会话 `work-task`、项目 `project`、用例 `case` |
| `shared/` | 与业务无关的基础设施：axios 客户端、设计令牌、通用组件、纯工具 | **无** | `shared/api`、`shared/ui`、`shared/lib`、`shared/config` |

> 说明：FSD 官方还含 `processes/`（已废弃），本项目不采用。`app` 位于最顶层，可依赖任意下层。

## 3. 切片（slice）与段（segment）

- 一个层由若干**切片**组成：`widgets/app-layout`、`features/case-generation`、`entities/work-task`。
- **一个切片只对应一个变更原因**。判定用名词/动词：`entities` 是名词（`case`、`defect`、`work-task`），`features` 是动词（`case-generation`、`mcp-manage`），`widgets` 是大块复合界面（`ai-task-list`、`artifact-panel`），`pages` 只做装配。
- 每个切片内部按**段**组织（按需建，不强制全建）：
  - `ui/` —— 展示组件（`PascalCase.tsx`），纯 props 驱动。
  - `model/` —— 状态、hook、业务逻辑（`useXxx.ts`、store 片段）。
  - `api/` —— 数据访问（`xxxClient.ts`），axios 调用唯一落点。
  - `lib/` —— 切片内纯工具函数。
  - `config/` —— 常量、feature flag、类型。
  - `index.ts` —— **public API**，见 §5。
- 切片目录名用 `kebab-case`（如 `ai-chat`、`mcp-manage`）。

## 4. 依赖规则（强制）

1. **单向**：import 方向只能是 `app → pages → widgets → features → entities → shared`。禁止反向、禁止跨层跳跃（如 `entities` import `pages`、`shared` import `features`）。
2. **同层切片隔离**：同层两个切片之间禁止直接 import 对方内部文件，只能经对方 `index.ts`。例如 `features/a` 不得 `import '../../features/b/ui/x'`，必须 `import { X } from '@/features/b'`。
3. **shared 零业务**：`shared/` 不得依赖任何业务层；`shared/ui` 只放无业务语义的通用组件与设计令牌，不得出现领域名词（如「用例」「会话」）。
4. **数据访问收口**：axios / 接口调用只能出现在切片 `api/` 段；UI 组件禁止直接拼接口 URL。服务端状态用 `model/` 里的 hook 封装，禁止散落在页面组件体内（轮询、重试、缓存语义关进 hook）。
5. **页面薄**：`pages/` 只做路由级组装与参数透传，禁止承载业务状态机、轮询与直接 fetch。新增/重写页面原则上 ≤300 行；超过必须在提交说明写明拆分计划或不能拆的理由。
6. **禁止平行目录**：不得新增 `components/`、`hooks/`、`services/`、`utils/` 等技术类型平铺目录；存量目录只作为迁移基线，随域迁移逐步消失。
7. **禁止重复造轮子**：新代码不得重复实现已有公共能力——错误文案提取（`response?.data?.error || message`）、`navigator.clipboard.writeText` 裸调用、结果/优先级/用例状态等标签映射常量，必须复用统一出处（`shared/lib/*` 或对应 `entities/*/config`）。
8. **`shared/ui` 有 public API**：组件统一具名导出，消费方只能 `import { X } from '.../shared/ui'`；禁止默认导出、默认导入与 `shared/ui/<file>` 深路径导入。迁移由 `scripts/check-frontend-architecture.mjs` 三条规则机器阻断。

## 5. 命名与 public API

沿用 `AGENTS.md` §1 既有约定，不另起一套：

| 类型 | 命名 |
|---|---|
| 组件 / 页面 | `PascalCase.tsx` |
| hook | `useXxx.ts` |
| 数据访问客户端 | `xxxClient.ts`（放 `api/` 段） |
| 纯工具 | `camelCase.ts`（放 `lib/` 段） |
| 类型 | `types.ts` |
| 切片目录 | `kebab-case/` |

- 每个切片对外只暴露 `index.ts`：显式具名 re-export（`export { X } from './ui/X'`），禁止 `export *` 通吃造成循环依赖与包体膨胀。
- 切片**内部**的文件之间可用相对路径互引；跨切片一律走对方 `index.ts`。

## 6. 现有目录 → 目标映射（迁移基线）

存量代码是**迁移基线**，不强制一次性搬家；按 §7 逐域迁移，迁完即合规。映射如下，供迁移时对号入座：

| 现状 | 目标层 | 说明 |
|---|---|---|
| `web/src/App.tsx`、`main.tsx`、`global.css` | `app/` | 路由树、Provider、全局样式（迁移期仍在根级，新文件不得再加根级入口） |
| `web/src/store.ts` | `entities/session/` | 会话/组织/项目上下文属于实体数据，放 `app/` 会被 pages 反向依赖；迁移时根 `store.ts` 保留 public API 转发，存量调用点不动 |
| `web/src/api.ts` | `shared/api/` | axios 客户端与拦截器；迁移时根文件保留显式转发 |
| `web/src/pages/*` | `pages/<route>/` | 已基本就位，按「薄页面」收敛 |
| `web/src/components/AppLayout.tsx`、`AgentDock.tsx` | `widgets/` | 布局壳 / 全局浮层 |
| `web/src/components/*`（通用：`ResizableTable`、`DangerConfirm`、`GrokBall`、`VirtualList`、`TrendAreaChart`、`PageFrame` 等） | `shared/ui/` | 无业务语义的通用组件 |
| `web/src/features/<domain>/*` | 拆入 `features/`、`entities/`、`widgets/` | 按职责拆分：交互→features，实体→entities，大块界面→widgets |
| `web/src/hooks/*` | `shared/lib/` | 通用 hook（如 `useAttachmentUpload`） |

## 7. 迁移顺序（棘轮）

1. **新代码 / 新拆文件必须符合 FSD**，不得延续旧平铺结构——这是硬性要求，无需等全仓迁移。
2. 存量按**业务域**迁移，每迁完一个域跑 `npm run verify`（见 `AGENTS.md` §1）。
3. **先做共享基础设施归位**：`api.ts → shared/api`、通用组件（`PageFrame`、`ResizableTable`、`DangerConfirm`、`GrokBall`、`AutoFitTitle`）→ `shared/ui`、`store.ts → entities/session`、`AiCaseParseDrawer → features/ai`。否则新切片一引用就落回存量目录，只能靠 allowlist 打补丁。
4. **首个纵向样板：缺陷域**。前端 `entities/defect → features/defect-* → widgets/defect-* → pages/defects`，后端同域 `modules/defects`（见 ADR-0004）。选它是因为现有 `features/defects` 已有切片雏形、页面内重复定义最集中（`STATUS_COLOR` 两份、`SEVERITY_LABEL`/`TYPE_LABEL` 页面副本、`PRIORITY_ORDER` 5 处），且能同时验证实体、交互、大块界面、页面装配四层。
5. 其余域按此顺序排队：**用例 → 执行 → 需求 → 接口测试 → 自动化 → 设置 → AI 工作台**。AI 工作台是跨页共享内核（`AgentDock`/`AiCaseParseDrawer` 都引用），放后面对齐其真实耦合面。
6. 迁移是纯结构搬移，**不改接口与行为**，也不混入类型收敛；保持 §2.1 风险级别对应的验证与交互闭环自查。
7. **迁移完成即删除旧文件**：新切片建立后，旧目录/旧文件必须删除或改为 public API 转发，禁止新旧两份实现并存。
8. **生效刚性：先行硬约束，立即生效，且已由机器门禁强制。** 本节规则对新增/新拆文件与改动文件中的新增代码即刻强制，存量违规只作迁移基线、不豁免新代码。门禁脚本 `scripts/check-frontend-architecture.mjs` 已纳入 `npm run verify`，采用**逐规则棘轮** allowlist（`scripts/frontend-architecture-allowlist.json`，只减不增）：新增文件、已有文件新增规则、切片缺 `index.ts`、层内直连 `http`、引用存量技术目录、新顶层入口均 `exit 1` 阻断；迁完一域用 `--prune` 收缩基线。脚本无法可靠判定的语义项（如「是否重复实现公共能力」）由 `/simplify` + `/code-review` 兜底。

## 8. 示例：AI 工作台按 FSD 拆分

```
app/                       # 路由、Provider、全局 store
pages/ai/                  # AiPage.tsx：只渲染 Tabs 外壳 + 装配，~40 行
widgets/
  ai-task-list/            # 会话记录侧栏
  artifact-panel/          # AiArtifactPanel（产物/待办/索引面板）
features/
  ai-chat/                 # 流式对话交互
    ui/    ChatComposer.tsx、ChatMessageList.tsx
    model/ useWorkbenchSession.ts、useCaseGeneration.ts
    api/   workbenchChat.ts（SSE 引擎）、workTasksClient.ts、caseGenerationClient.ts
    index.ts
  mcp-manage/              # MCP 服务 CRUD（原 MCP tab + Modal）
  skill-manage/            # Skills CRUD（原 Skills tab + Modal）
entities/
  work-task/               # 会话任务实体：model + api + 最小展示
shared/
  api/                     # axios 客户端
  ui/                      # GrokBall、ResizableTable、ChatImageTray…（无业务语义）
  lib/                     # 纯工具
```

要点：`useCaseGeneration`（轮询/取消/深链恢复/查重）与 `useWorkbenchSession`（单例订阅 + 切项目重置）落在 `model/`；接口调用落在 `api/`；`pages/ai` 只剩装配。

## 9. 反模式（不要做）

- ❌ 把对话 UI 拆到原子级（`Composer` 再拆 `Button`/`Textarea`）：流式重渲染敏感，拆太细害性能与可读性。
- ❌ 在 `shared/` 放业务逻辑或领域组件（会把「基础设施」变成第二个 `features`）。
- ❌ 页面直接 `http.get/post` 或内联 `setInterval` 轮询。
- ❌ 同层切片互相 `import '../../other-slice/ui/x'` 绕过 public API。
- ❌ `index.ts` 用 `export *` 通吃。
- ❌ 为「看起来正规」而不顾实际地把一个小组件拆成四五个文件。
- ❌ 以「先放着」为由保留旧平铺文件与新切片两份实现。
- ❌ 新建 `src/services/`、`src/hooks/`、`src/utils/` 等技术类型平铺目录。

## 10. 校验

- 类型与构建：`npm run verify`（`AGENTS.md` §1）。
- 分层审查：提交前 `/simplify` + `/code-review`，按本文件与 `AGENTS.md` §2.10 核对依赖方向、切片隔离、数据访问收口、页面厚度。
- 机器门禁：`npm run check:frontend-architecture`（已纳入 `npm run verify`），逐规则棘轮；`--report` 看当前违规分布，`--prune` 收缩基线。门禁覆盖不到的语义项（重复实现公共能力、组件拆分粒度）仍由人工审查兜底。
