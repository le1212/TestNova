# ADR-0003：前端分层架构（Feature-based / Feature-Sliced Design）

- 状态：Accepted
- 日期：2026-11-30
- 决策人：项目负责人
- 关联：`AGENTS.md` §2.10、[`docs/frontend-architecture.md`](../frontend-architecture.md)、用户「将 FSD 范式写入 agents 文档作为全项目硬性规则」的要求

## 背景

前端 `web/src` 长期采用**平铺结构**：`pages/`、`components/`、`features/`、`hooks/` 与根级 `store.ts`、`api.ts` 并列，没有统一的层与依赖方向。

典型症状集中在 AI 工作台：`pages/AiPanel.tsx` 单文件 1543 行，包含——

1. 三个互不耦合子系统（助手对话 / MCP 服务 CRUD / Skills CRUD）的状态与 JSX 熔在一处；
2. 用例生成的整套异步状态机（建任务 → 轮询 → 结算 → 取消 → 深链恢复 → 查重）平铺在组件体内，含 4 个 ref 防串；
3. 数据访问散落为内联 `http.get/post`，轮询与切项目重置写在组件里；
4. 同一派生值（产物摘要）两处各写一遍、切项目重置职责散在两个 effect。

这些不是「行数多」本身，而是**没有界面 / 交互 / 实体 / 基础设施的边界**：无法单测、无法复用、无法并行开发，任何改动都要在上帝文件里做。缺少一条可判定的分层规则，是问题的结构性根因。

## 决策

采用 **Feature-based 原则下的 Feature-Sliced Design（FSD）严格五层**，作为 `web/src/**` 全前端的硬性架构不变式：按业务能力（而非技术类型）切分切片，切片只对应一个变更原因。

```
app/ → pages/ → widgets/ → features/ → entities/ → shared/
```

- **依赖单向**：只允许上层 import 下层，禁止反向与跨层跳跃；
- **同层切片隔离**：跨切片只经对方 `index.ts`（public API）；
- **切片内按段组织**：`ui/` `model/` `api/` `lib/` `config/`；
- **数据访问收口**：axios 调用只在切片 `api/`，服务端状态用 `model/` 的 hook 封装；
- **页面薄**：`pages/` 只做路由级组装。

存量代码作为**迁移基线**，按业务域棘轮迁移（见 `docs/frontend-architecture.md` §7），新增/新拆代码立即遵循。硬性条款写入 `AGENTS.md` §2.10。

## 备选方案对比

| 方案 | 正确性 | 复杂度 | 可维护性 | 性能 | 风险 | 结论 |
|---|---|---|---|---|---|---|
| A 仓库适配版（`features/<域>/` 平铺 + 角色后缀，不加五层） | 满足 | 低 | 中 | 无影响 | 低 | 落选：与现有 `features/requirements/` 最贴近、迁移成本最低，但用户明确要求严格 FSD 以保证长期一致性与显式分层 |
| B 严格 FSD 五层（采纳） | 满足 | 高（需建 `app/entities/widgets/shared` 四层并逐域迁移） | 高（边界清晰、可单测、可并行） | 无影响（按需 `index.ts` 具名导出，避免 `export *` 膨胀） | 中（迁移期长尾，靠棘轮收敛） | **采纳**：用户拍板；长期结构最清晰、约束最显式 |
| C 引入 Redux / TanStack Query 重写数据层 | 满足 | 高 | 中 | 视情况 | 高 | 落选：FSD 与状态/查询库正交；引入额外库与改写量不成比例（对齐 ADR-0002「拒绝大改依赖」的取舍） |

> 依据 `docs/agent-playbook.md` §6.4：存在两个及以上可行方案时必须对比并说明落选原因。

## 后果

- **正面**：界面/交互/实体/基础设施边界显式化；组件可单测；业务域可并行开发；`AiPanel.tsx` 这类上帝文件被结构性拆解。
- **代价**：需新建四个顶层目录并逐域迁移，迁移期存在「新旧并存」长尾；跨切片必须走 `index.ts`，比深路径 import 略繁琐。
- **生效刚性**：`AGENTS.md` §2.10 为先行硬约束，自写入即对新增/新拆/改动文件中的新增代码生效，存量仅作迁移基线；机器门禁 `scripts/check-frontend-architecture.mjs` 已接入 `npm run verify`，采用逐规则棘轮 allowlist，新增文件、切片缺 `index.ts`、层内直连 `http`、引用存量技术目录均即时阻断；脚本无法可靠判定的语义项（如「是否重复实现公共能力」）由 `/simplify` + `/code-review` 兜底。
- **后续跟进**：
  1. 首个纵向样板改为**缺陷域**（`pages/defects` + `entities/defect` + `features/defect-*` + `widgets/defect-*`）：它同时覆盖实体、交互、大块界面与页面装配四层，且后端有同域模块化样板可对照；AI 工作台（`AiPanel.tsx`）作为跨页共享内核，改由 `features/ai` 先承接其对话抽屉，后续单独迁移；
  2. 共享基础设施先行归位：`api.ts → shared/api`、通用组件 → `shared/ui`、会话状态 → `entities/session`，避免新切片继续引用存量技术目录；
  3. 每个迁移域保持接口与行为不变，跑 `npm run verify` 并用 `--prune` 收缩基线。

## 回滚方式

分层为**纯目录与依赖结构调整**，不改接口、数据与运行时契约，回滚按域进行：把迁移后的切片还原到迁移前的平铺文件即可，无数据迁移。若决定整体放弃 FSD，回退方式为：删除 `AGENTS.md` §2.10 与 `docs/frontend-architecture.md`，并将本 ADR 标注 `Superseded by NNNN`（另立新决策，不删改原文）。
