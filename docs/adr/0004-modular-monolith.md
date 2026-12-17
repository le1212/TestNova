# ADR-0004：后端模块化单体（modules 纵向切片 + DDD 定边界）

- 状态：Accepted
- 日期：2026-12-01
- 决策人：项目负责人
- 关联：`AGENTS.md` §2.3、§2.12；[ADR-0002](0002-layered-architecture.md)；[`docs/architecture-migration-status.md`](../architecture-migration-status.md)

## 背景

ADR-0002 已完成**技术分层**：`routes → services → repositories → db` 的依赖方向由 `scripts/check-architecture.mjs` 棘轮门禁守住，存量基线已清零。但它只解决「SQL 该写在哪」，没有解决「业务边界在哪」：

1. `server/src` 仍按技术类型平铺：`routes/` 74 个文件、`services/` 163 个文件（40k 行）、`repositories/` 77 个文件（25k 行），没有 `modules/`。同一条业务线（缺陷）的 HTTP 适配、用例编排、SQL 分散在三个顶层目录。
2. 上帝文件按「表/页面」聚合而非按用例：`services/defects.ts` 1,734 行 / 74 个导出，`repositories/defects.ts` 1,596 行 / 120 个导出；同类还有 `prototypes.ts`、`caseImport.ts`、`gitlab.ts`。一个文件承担 10+ 个变更原因。
3. 存在真实的反向依赖：`services/defectImport.ts`、`defectComment.ts`、`defectRegression.ts`、`zentaoSyncOrchestrator.ts` 都 import `routes/defects/helpers.ts`，而该文件再把 `services/defects.ts` 的符号转出去，形成 4 条 `services → routes → services` 环。旧环检测只扫 `services+repositories`，完全看不见。
4. 适配层把路由模块当作服务门面：`ai/writeTools.ts`、`bot/agent_runner.ts`、`mcpServer/tools/*` 从 `routes/defects.ts` 取 `createDefect`/`transitionDefect`，路由文件被迫承担服务导出职责。

在 MySQL 阶段 2 的异步化改造中，这类结构会让每次改动同时触碰路由、服务、仓储三层，冲突面与回归面都被放大。

## 决策

采用**模块化单体**：按限界上下文（业务能力）纵向切分 `server/src/modules/<domain>/`，模块内部保持 `routes → services → domain → repositories` 的单向依赖；模块之间只能经 `<domain>/index.ts` 公开契约调用。

```
modules/<domain>/
  index.ts          # 唯一 public API：显式具名 re-export，禁止 export *
  routes.ts         # 模块内 HTTP 适配（也可拆 routes/）
  services/         # 用例编排（application）：事务边界、权限、审计
  domain/           # 纯领域：聚合不变量、状态机、标签、快照规则；禁止 koa/db/asyncDb/repositories/services
  repositories/     # 该模块拥有的 SQL 与行映射
```

关键约束：

- **模块归属按聚合根定**，不按表/页面定。一个模块拥有自己的聚合与其持久化；跨聚合只经对方 public API 或显式编排，禁止跨模块大事务、禁止直读他域表。
- **外部系统一律做防腐层（ACL）**：缺陷模块内的禅道同步、导入管线属于支撑子域，对外部字段做映射，不把外部模型渗进领域层。
- **事务唯一写法不变**：仍只在 service 层 `asyncDb.tx`，repository 接收 `AsyncQueryable`（ADR-0001 / AGENTS §2.4）。
- **`db/` 继续全局共享**：schema 片段与 migrations 是跨模块的基础设施，不迁入模块；迁移仍 append-only。
- **迁移期兼容**：存量调用方多、本轮不改调用点的旧文件可作为**过渡转发器**（`TRANSITIONAL_FORWARDERS`，只减不增），只做模块 public API 转发；迁移完成后删除条目并把调用方改指 `modules/<domain>/index.js`。
- **DDD 判定四问**（AGENTS §2.12）：谁拥有数据？谁改这条规则？事务边界在哪？能否独立测试与删除？任一不清不得新建模块。

首批试点：**缺陷域**（`modules/defects`）。它同时命中上帝文件、真实循环与适配层误依赖三类问题，做完即可复制到用例、执行、需求、接口测试等域。

## 备选方案对比

| 方案 | 正确性 | 复杂度 | 可维护性 | 性能 | 风险 | 结论 |
|---|---|---|---|---|---|---|
| A 维持技术分层，只继续拆 service 文件 | 满足「SQL 落点」 | 低 | 中（同域代码仍分散三层，环仍可能跨层出现） | 无影响 | 低 | 落选：不解决边界与反向依赖，拆完仍是「按表聚合」 |
| B 模块化单体 + DDD 定边界（采纳） | 满足 | 中高（需逐域搬移并更新调用方） | 高（同域内聚、跨域契约显式、可独立测试/删除） | 无影响（同进程内调用） | 中（迁移长尾，用棘轮 allowlist 收敛） | **采纳**：与 AGENTS §2.12 目标一致，样板域可验证 |
| C 拆微服务 | 边界最硬 | 极高（部署、网络、分布式事务、运维） | 中 | 增加网络开销 | 极高 | 落选：单体 SQLite/MySQL 单库、团队规模与运维能力不匹配 |
| D 按数据库表建模块 | 机械可判定 | 低 | 低（贫血模型、跨表事务被切碎） | 无影响 | 中 | 落选：违反「一个用例一个事务」，聚合边界会被表结构绑架 |

> 依据 `docs/agent-playbook.md` §6.4：存在两个及以上可行方案时必须对比并说明落选原因。

## 后果

- **正面**：同一业务线的路由/用例/领域/SQL 收敛在一个目录；跨模块依赖显式且可静态阻断；服务层反向依赖路由层的环被结构性消除；大文件按用例拆分后可独立测试。
- **代价**：迁移期存在「全局目录 + modules」并存长尾；`modules/<d>/index.ts` 成为需要维护的公开契约；跨模块调用比深路径 import 略繁琐。
- **关注点**：模块内部 service 仍可调用尚未模块化的全局 service（如通知、审计），这是迁移期允许的方向；反向（全局模块深路径 import 模块内部）由门禁阻断。
- **后续跟进**：
  1. 缺陷域样板完成后，按「用例 → 执行 → 需求 → 接口测试 → 自动化 → 设置」顺序逐域迁移；
  2. 每域迁移后删除对应 `TRANSITIONAL_FORWARDERS` 条目并 `--prune` 架构基线；
  3. 全局 `services/`、`repositories/` 目录随域迁移清空后，门禁改为只允许 `modules/**`。

## 回滚方式

纯代码结构搬移，不改表、不改接口、不改运行时契约，回滚按域进行：把模块内文件移回原顶层目录并恢复调用方 import 即可，无数据迁移。若整体放弃模块化，删除 `AGENTS.md` §2.12、本 ADR 标注 `Superseded by NNNN`，并把 `check-architecture.mjs` 的 modules 规则退回只校验技术分层；已迁移域的代码可保留（等价于更内聚的分层结构），不产生数据风险。
