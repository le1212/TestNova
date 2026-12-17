# 代码健康：单一事实源与规模边界

> 硬性条款见 [`AGENTS.md`](../AGENTS.md) §2.3、§2.11；服务端分层决策见 [ADR-0002](adr/0002-layered-architecture.md)。
> 本文件是按需详规层，给出判定口径、已知重复基线清单与迁移顺序；与 `AGENTS.md` 冲突时以 `AGENTS.md` 为准。

## 1. 为什么

当前仓库的三类结构性问题都有同一根因：**按数据表或页面聚合，而不是按变更单元聚合**。

| 症状 | 证据 |
|---|---|
| 服务层按表聚合 | `services/defects.ts` 1734 行、74 个导出，混合领域逻辑、`parseJson`、`sanitizeMarkdown`、附件、审计、通知 |
| 服务层职责跨子域 | `services/settings.ts` 41 个导出，横跨 AI、摘要、通知、Figma、原型同步、个人资料、用户管理、角色管理 |
| 服务层混合关注点 | `services/cases.ts` 40 个导出，同时承担展示辅助、权限判断、审计、筛选、CRUD、回收站 |
| 前端重复定义 | `STATUS_LABEL` 已收口到单一事实源；错误文案、剪贴板、日期格式化已收口到 `shared/lib`；剩余 `admin` 业务权限判断 26 文件 |
| 页面堆积 | `web/src/pages` 30 个文件 23,126 行，8 个超过 800 行；web 无任何测试（2026-12-01 实测 0 个） |

文件大只是表象，真正的病是**一个文件吸收了一个域的所有横切关注点**。所以修法不是均分文件，而是按用例边界拆。

## 2. 服务层拆分

### 2.1 判定口径

- 一个 service 文件只对应一个子域或用例族。
- 出现下列任意信号即视为职责混杂，必须拆分或说明：
  - 单文件导出函数 >30，或行数 >600；
  - 文件内出现通用工具（JSON 解析、字符串/日期处理、markdown 清洗）；
  - 文件内实现权限、审计、通知等横切能力；
  - 文件 import 其他子域的内部实现。
- 拆分依据是**用例边界**，不是读写分离、不是表结构、不是行数均分。

### 2.2 目标结构

```
server/src/services/
  defects/
    index.ts          # 对外只导出用例级函数
    flow.ts           # 创建/流转/批量/合并
    attachments.ts    # 附件上传/删除/引用
    comments.ts       # 评论
    query.ts          # 列表/详情/统计
    labels.ts         # 状态/严重度标签唯一事实源
  settings/
    index.ts
    ai.ts             # AI 设置与用量
    notifications.ts  # 通知与摘要
    users.ts          # 用户管理
    roles.ts          # 角色管理
    profile.ts        # 个人资料与密码
```

- 跨子域只能 `import { x } from '../services/defects'`（经 `index.ts`），禁止 import `defects/query.ts` 内部文件。
- `routes/` 只 import 子域 `index.ts` 的公开函数，不 import 子域内部文件。
- 横切能力下沉：审计（`logAudit` 从 `backup.ts` 独立）、通知、权限判断归平台模块，业务 service 只调用，不复制实现。
- 通用工具下沉到 `server/src/lib/`（或已有对应模块），不得留在 service 文件里。

### 2.3 反例

- ❌ 按表拆成 `defects-read.ts` / `defects-write.ts`：读写分离不是用例边界。
- ❌ 把 74 个函数平均分到 4 个文件：每个文件仍无明确归属。
- ❌ 把权限判断写成 `canEditCaseUser` 放在 cases service 里，另一个 service 再写一份。

## 3. 重复定义

### 3.1 判定

同一组常量、映射或函数在 **2 处以上**出现，且修改时需要同步变更，即判重复定义。同名不同义不算（例如执行结果 `RESULT_LABEL` 与缺陷状态 `STATUS_LABEL`）。

### 3.2 已知基线清单

| 模式 | 唯一事实源 / 目标 | 现状与待迁移 |
|---|---|---|
| 缺陷状态标签 | `web/src/entities/defect/config/labels.ts` 的 `STATUS_LABEL` | 后端同步点 `server/src/modules/defects/domain/labels.ts`；`ImportModal` 的 `STATUS_LABELS` 是用例状态，语义不同不合并 |
| 开放缺陷状态集合 | 前端 `entities/defect/config/labels.ts` + 后端 `modules/defects/domain/workflow.ts` | 两端各一份并互相标注同步点；禁止出现第三份 |
| 错误文案提取 | `web/src/shared/api/client.ts`（全局拦截器，事实源）+ `shared/lib/errorText.ts` | 业务文件 0 处裸写；`shared/api/client.ts` 已列入脚本豁免 |
| 剪贴板 | `web/src/shared/lib/clipboard.ts` | 已收口，业务文件 0 处裸 `navigator.clipboard.writeText` |
| 权限判断 | 权限码唯一事实源 `server/src/rbac.ts` 的 `PERMISSIONS`；前端只经 `shared/lib/permissions.can()` | 新增 `prototype.write`、`api_test.write`、`automation.read/write`、`regression.write`、`annotation.write`、`bug.edit`，均登记等价旧码回填；`isSystemAdmin` 只用于系统级能力，不再按角色码猜业务权限 |
| 日期格式化 | `web/src/shared/lib/date.ts` | 展示格式化统一 `formatDate`；表单/比较仍用 dayjs |
| 其他标签映射 | 各自语义 | `RESULT_LABEL`、`RUN_STATUS_LABEL`、`JOB_STATUS_LABEL`、`STATUS_LABELS` 不合并 |

### 3.3 服务端 SQL/仓储重复（分层迁移专项）

分层迁移禁止“复制式下沉”：同一张表、同一条查询在多个 repository 里各写一份，等同于两套事实源。

- 唯一归属：`projects`、`modules`、`versions`、`cases`、`defects`、`execution`、`requirements` 等实体查询归各自域仓储；其它域仓储只能 import 复用。
- 同步/异步两套调用形态可共存于同一仓储文件，但 SQL 只写一份（共享常量）；`*Sync` 必须带后缀并注明过渡。
- 禁止跨文件完全相同的函数体；通用工具（JSON 解析等）放 `server/src/lib/`。
- 审计脚本：`node scripts/audit-duplication.mjs --strict`（阻断仓储重复 SQL、跨文件同体函数、同文件重复 import）。`npm run check:duplication` 已接入 `npm run verify`。
- 同名但不同义（如 automation/mock/performance 各自的 `findScenarioById`）不算重复；需要时用域名限定命名，不强行合并。
- 已知的同名不同义集合：automation/mock/performance 的 `scenario` CRUD、gitlab/mock 的 `rule` CRUD、settings 对 openApi/notificationTemplates/qualityDigest 的公开转发壳；这些是不同表或不同用例契约，合并会改变行为。


### 3.3 收口原则

1. 先建唯一事实源，再改引用，最后删副本；禁止先删后补。
2. 跨端共用的枚举两端各留一份时，两处文件头必须写 `// 同步点：<对方路径>`；出现第三份即违规。
3. 不合并同名不同义的常量；不为"消灭重复"制造错误耦合。
4. 重复定义不追求脚本全判，按本清单在 `/code-review` 中核对。

## 4. 规模阈值

| 类型 | 阈值 | 超限处理 |
|---|---|---|
| 前端页面 | 300 行 | 拆分计划或不能拆的理由 |
| 前端 feature 组件 | 400 行 | 视为拆分信号，评审确认 |
| 后端 service / repository | 600 行 | 必须拆分 |
| 后端 route | 300 行 | 必须拆分 |
| 模块内 service / repository / domain | 600 行 | 必须拆分 |
| 模块内 route | 300 行 | 必须拆分 |
| service 导出函数（含模块内 service） | 30 个 | 必须拆分 |

- 存量超限文件只减不增；新增文件不得突破。
- 阈值是信号，不是目标：一个 500 行的纯表格组件不一定坏，一个 250 行但混合请求、状态机、UI 的组件一定坏。

### 4.1 存量规模基线（2026-11-30 扫描）

| 区域 | 超阈值文件 / 总数 | 阈值 |
|---|---|---|
| `web/src/pages` | 23 / 30 | 300 行 |
| `web/src/features` | 12 / 63 | 400 行 |
| `web/src/components` | 8 / 43 | 400 行 |
| `server/src/services` | 15 / 136 | 600 行 |
| `server/src/repositories` | 7 / 43 | 600 行 |
| `server/src/routes` | 11 / 74 | 300 行 |
| `server/src/ai` | 8 / 63 | 600 行 |
| `server/src/modules` | 0 / 0（目录尚未建立） | 服务/仓储 600、路由 300 |

合计 84 个文件超阈值（前端 43、后端 41）。2026-12-01 复测合计 **71**（前端 FSD 迁移 + 服务端 defects 模块化后下降）；service 导出超限 **4**。实际基线以 `scripts/code-health-allowlist.json` 为准。模块目录建立后，模块内路由按 300、其余按 600 纳入同一棘轮。重点文件：

- 前端页面：`ApiTest` 2209、`Regression` 2122、`Requirements` 1960、`Execute` 1543、`AiPanel` 1542、`Settings` 1479、`Cases` 1437、`VersionDetail` 1314。
- 前端 feature：`TestPointWorkbenchDrawer` 2037、`RequirementReader` 1566、`DefinitionWorkbench` 1561、`ProtoDocDraftModal` 1502、`RequirementScenarioModal` 1188。
- 后端 service：`defects` 1734（74 个导出）、`settings` 41 个导出、`cases` 40 个导出、`gitlab` 39 个导出、`automation` 37 个导出、`caseImport` 32 个导出。
- 后端 repository：`gitlab` 1364、`defects` 1239。
- 后端 AI 适配层：`caseDesign` 1850、`tools` 1546、`client` 1122。

这份清单是迁移基线，只能缩小；新增文件不得突破阈值。数量变化时更新本表，不在 AGENTS 里写死数字。

## 5. 迁移顺序（棘轮）

1. **先收口重复定义**（低风险、不改行为）：`STATUS_LABEL`、`OPEN_DEFECT_STATUSES`、错误文案、剪贴板、权限判断。
2. **拆 `defects` service**：测试最多，先做；按 flow / attachments / comments / query 拆。
3. **拆 `settings` service**：按 ai / notifications / users / roles / profile 拆。
4. **拆 `cases` service**：先抽展示辅助与权限判断，再拆 CRUD 与回收站。
5. 其余 >600 行 service / repository 逐域收敛。

每一步必须：跑 `npm run verify`、保留原有测试、旧文件删除或改为 public API 转发、不改变 HTTP 契约。

## 6. 门禁

- 已接入：`npm run check:architecture`（服务端分层 + 模块化单体模块规则）、`npm run check:frontend-architecture`（FSD 分层，逐规则棘轮 allowlist）、`npm run check:code-health`（循环依赖含 `server/src/modules`、重复模式、文件规模、service 导出，棘轮 `scripts/code-health-allowlist.json`），全部在 `npm run verify` 中阻断。
- 未使用 import 由 `npm run check:duplication` 阻断；未使用变量由 `npm run check:unused` 阻断（TS AST，棘轮基线 `scripts/unused-vars-allowlist.json`，当前 64 文件 / 87 处；`--report` / `--write-allowlist` / `--prune`）。构造器参数属性（`public/private/protected/readonly`）与 `_` 前缀参数不计。
- 人工：提交前 `/simplify` + `/code-review`；`/code-review` 必须按 §3.2 清单核对重复定义。

## 7. 反模式

- ❌ 按表或按页面拆 service，拆完仍是"表服务"。
- ❌ 把通用工具、权限、审计、通知塞进业务 service。
- ❌ 为消灭重复合并不同语义的常量。
- ❌ 新建 `common.ts`、`utils.ts`、`helpers.ts` 垃圾桶文件。
- ❌ 一次性全仓重构；必须按域棘轮，每步可回滚。

## 8. 数据库 schema 与迁移

> AGENTS §2.5 只写全项目通用的 schema/迁移约束；本节承接具体文件路径、测试与拆分步骤。

### 8.1 现状

- `server/src/db/schema.ts`：已拆分为入口（约 35 行）+ `schema/<domain>.ts` 9 个片段（core / execution / automation / defects / collaboration / ai / platform / apiTest / requirements），共 63 张表、69 个索引；`initializeSchema` 包事务执行。
- `server/src/db/migrations/`：131 个迁移版本，其中 60 个迁移文件包含 `CREATE TABLE`，说明基线不是完整最新快照，新库必须跑全量迁移。
- `schema_migrations` 已增加 `checksum`：新应用迁移记录 `up` 函数源码的 SHA-256，已应用且非空的迁移在启动时校验；历史迁移允许 `checksum NULL`（存量库平滑升级）。执行器 `ensureMigrationTable` 会自动为旧表补列。
- 新增 `server/test/migrationChecksum.test.ts`：新迁移记录、内容变更阻断、历史空值兼容、旧表补列四条路径。
- 已新增 `server/test/schemaBaseline.test.ts`（基线 fixture 对比 + 全量迁移幂等/不丢表列 + 迁移版本唯一升序）与 `server/test/schemaParity.test.ts`（初始基线 + 全量迁移 vs 当前基线 + 全量迁移，对比表/列/外键/索引）。
- 新增迁移 130 补齐基线索引 `idx_records_version_case_latest`；`runMigrations` 增加 `ensureLegacyAutomationTables` 兼容补丁，仅旧 `automation_run_items`（无 revision_id 列）触发，修复 033/083 引用旧资产表缺失导致的升级失败。
- 已修复迁移 050/042 注册顺序错位（050 曾排在 042 前）。

### 8.2 目标

- 基线按域拆到 `server/src/db/schema/<domain>.ts`，`initializeSchema` 按外键依赖顺序调用，并用 `db.transaction` 包住。
- 基线冻结：新表/新列只写迁移，不回写 `schema.ts`（squash 批次除外）。
- 保留 parity 测试：新库（基线 + 全量迁移）与旧库（只跑全量迁移）的 `sqlite_master` 结构一致。
- `schema_migrations` 记录并校验 checksum；已应用版本在代码中缺失（被删除）视为启动失败。
- 迁移禁止删除/编辑；squash 属于 P0：备份生产库、跑 parity、人工确认、提供回滚。

### 8.3 迁移顺序

1. [已完成] 基线快照 + 全量迁移完整性测试（`schemaBaseline.test.ts`）。
2. [已完成] 按域拆分 `schema.ts`，fixture 对比通过。
3. 基线冻结约定：新表/列只写迁移（已写入 AGENTS §2.5，待执行）。
4. [已完成] `schema_migrations` checksum：新迁移记录 `up` 源码 SHA-256，已应用且非空时启动校验；历史迁移允许空。
5. [已完成] 完整 parity：初始基线 fixture + `schemaParity.test.ts`；同时修复旧资产表兼容与迁移 130 索引补齐。
6. 可选 squash，单独排期，不与前五步混做。

### 8.4 不建议

- 删除迁移、删除表、按行数机械切分。
- 引入 Prisma / Drizzle 重写（130 个手写迁移 + 生产库，成本远高于收益）。

### 8.5 域 → 表清单

| 域文件 | 表 |
|---|---|
| `core.ts` | `users`、`projects`、`project_endpoints`、`business_domains`、`modules`、`cases`、`case_insights`、`case_ai_optimizations`、`case_insight_users`、`filter_views` |
| `requirements.ts` | `requirements`、`requirement_points`、`requirement_point_ai_analysis`、`req_comments`、`test_points` |
| `execution.ts` | `versions`、`version_members`、`version_cases`、`version_case_assignments`、`rounds`、`round_cases`、`exec_records`、`reports` |
| `defects.ts` | `defects`、`defect_cases`、`defect_exec_records`、`defect_requirements`、`defect_versions`、`defect_comments`、`defect_events`、`defect_ai_suggestions`、`defect_shares`、`defect_watchers`、`defect_templates` |
| `automation.ts` | `automation_environments`、`automation_scenarios`、`automation_scenario_revisions`、`automation_case_links`、`automation_scenario_runs`、`automation_scenario_run_items`、`automation_scenario_attempts`、`automation_scenario_artifacts`、`automation_runs`、`automation_run_items` |
| `collaboration.ts` | `notifications`、`case_comments`、`case_action_logs` |
| `ai.ts` | `skills`、`skill_files`、`mcp_configs`、`mcp_capabilities`、`ai_memory`、`ai_todos`、`ai_tasks`、`ai_work_tasks`、`ai_work_messages`、`ai_attachments`、`ai_chunks`、`ai_vector_jobs` |
| `platform.ts` | `settings`、`audit_logs` |
| `apiTest.ts` | `api_cases`、`api_history` |

新增表时先按域定位文件；跨域引用按 `core → requirements → execution → defects → automation → collaboration → ai → platform → apiTest` 的依赖顺序放置，不要塞进无关域。
