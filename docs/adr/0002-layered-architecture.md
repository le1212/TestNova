# ADR-0002：服务端分层架构（routes → services → repositories → db）

- 状态：Accepted
- 日期：2026-11-30
- 关联：`AGENTS.md` §2.3、`docs/agent-playbook.md` §20.2、`scripts/check-architecture.mjs`

## 背景

服务端长期采用「路由/服务文件内联 SQL」的写法：`server/src` 中 236 个 TS 文件含 SQL，
65/74 个路由文件直接访问数据库，`db.prepare` 调用点 1,000+。这带来四个问题：

1. **职责混杂**：HTTP 适配、业务规则、SQL 与事务边界混在同一个函数里，无法单独测试；
2. **事务边界不统一**：`asyncDb.tx` 散落在路由处理器中，跨域写操作缺少统一约束；
3. **迁移成本外溢**：SQLite → MySQL 的方言差异会扩散到所有业务文件；
4. **安全与规范靠人肉**：参数化虽然已达标，但「新增 SQL 写到哪一层」没有机器约束。

## 决策

采用**三层 + 基础设施层**的模块化单体结构，并在编译/门禁层强制依赖方向：

```
routes/          HTTP 适配：鉴权、参数读取、响应赋值；禁止 SQL、asyncDb、repository 直接导入
  ↓
services/        用例编排：业务规则、权限校验、审计、事务边界（asyncDb.tx）；禁止 SQL
  ↓
repositories/    数据访问：SQL、行映射、方言适配；接收 AsyncQueryable 以复用事务
  ↓
db/              基础设施：连接、asyncDb、迁移、schema
```

### 依赖规则

1. `routes/**` 只能依赖 `services/**`、`http/**`、`auth`、`rbac` 与类型；
2. `services/**` 只能通过 `repositories/**` 访问数据；仅允许 `asyncDb.tx` 用于事务编排；
3. `repositories/**` 只包含 SQL 与行映射，不导入 Koa/HTTP/业务服务；
4. `ai/**`、`mcpServer/**`、`bot/**`、`feishu/**`、`wecom/**` 是适配层，不得包含 SQL；
5. `db/**` 与 `db/migrations/**` 是唯一例外，允许 SQL 与 DDL。

### Repository 约定

- 每个领域一个文件：`server/src/repositories/<domain>.ts`；
- 导出语义化函数（`findX`/`listX`/`insertX`/`updateX`/`deleteX`），不导出 SQL 常量给上层；
- 每个函数最后一个参数是 `database: AsyncQueryable = asyncDb`，保证服务层事务可组合；
- 返回行类型定义在 repository 文件或 `repositories/types.ts`，禁止 `any` 穿透到路由；
- 复杂查询（CTE/多表 join/动态 WHERE）留在 repository 内，服务层只接收结果。

### 事务约定

- 事务只在 service 层开启：`await asyncDb.tx(async (tx) => { ... })`；
- repository 函数接收 `tx` 作为 `database` 参数，不自行开启事务；
- 禁止嵌套事务；禁止在 routes 中开启事务。

## 迁移策略

采用 **ratchet（棘轮）** 而非一次性全量重写：

1. 存量违规文件记录在 `scripts/architecture-allowlist.json`（当前数量以门禁输出为准）；
2. `npm run check:architecture` 对基线外新增违规立即失败；
3. 每迁完一个域，从 allowlist 删除对应文件；基线只能缩小，不能扩大；
4. 迁移顺序：routes 层（胖控制器）→ services 层（SQL 下沉）→ ai/mcp/适配层；
5. 每个域迁移必须补 repository/service 测试，并跑 `npm run verify`。

## 备选方案

| 方案 | 结论 |
|---|---|
| 一次性全量搬家 2,000+ SQL | 落选：diff 过大、无法 Review、回归风险不可控 |
| 引入 Prisma/Drizzle/Kysely 重写 | 落选：依赖与改写量过大，现有 SQL 含大量 CTE/方言，收益不成比例 |
| 保持现状仅加 asyncDb | 落选：只解决驱动抽象，不解决职责与可测试性 |
| 按域渐进分层 + 机器门禁（采纳） | 采纳：每批可回滚、可验证、可并行 |

## 后果

- 正面：路由变薄、SQL 集中、事务边界清晰、MySQL 方言可收敛、repository/service 可单测；
- 负面：迁移期存在 allowlist；每个域会新增一层函数调用；需要持续维护门禁；
- 回滚：按域回滚；repository/service 是纯重构，不改数据库结构与接口契约。

## 验收口径

- `npm run check:architecture` 通过且 allowlist 持续缩小；
- 新增业务代码 routes 中 SQL/asyncDb 为 0；
- 每个迁移域有 repository + service 测试；
- `npm run verify` 六项全绿。
