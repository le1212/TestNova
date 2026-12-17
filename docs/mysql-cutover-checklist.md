# MySQL 切驱动清单（阶段 2）

> 状态（2026-12-01）：**基础设施与只读主链路已验证；业务写路径仍有同步数据库访问，禁止切换生产。**
> 切驱动属于 P0：必须完成下方「切换前必须清零」、两次预演通过、备份与回滚方案确认并人工批准。

## 已就绪

| 能力 | 入口 | 验收证据 |
| --- | --- | --- |
| 驱动选择 | `src/db/driver.ts`（`TCM_DB_DRIVER=mysql` + `TCM_MYSQL_URL`） | `test/driver.test.ts` |
| 驱动分支 | `src/db/connection.ts` / `src/db/index.ts`（MySQL 跳过 SQLite 建表/迁移/seed，改为基线+触发器+settings 缓存） | 隔离库启动冒烟（见下） |
| MySQL 连接池/事务 | `src/db/mysql.ts`（FOUND_ROWS、dateStrings、PIPES_AS_CONCAT、runDdl） | `test/mysqlAdapter.test.ts` |
| 基线建库 | `src/db/mysqlBootstrap.ts`（`ensureMysqlBaseline`，幂等；写入 `version=0` 基线标记） | `test/mysqlBootstrap.test.ts`（154 表/214 索引/338 外键） |
| 基线 SQL | `docs/mysql-schema.sql` / `src/db/mysqlBaseline.ts`（同源生成） | 结构等价校验 0 列差；2026-12-01 补 `schema_migrations.checksum` 后重生成 |
| 数据迁移 | `scripts/migrate-sqlite-to-mysql.mjs`（流式、显式 ID、日期归一、孤儿校验、迁移前临时移除触发器） | 两次预演：154 表 / 345,260 行 / 外键孤儿 0 |
| 数据校验 | `scripts/verify-mysql-migration.mjs` | 两次预演全通过（行数/ID 总和/文本字节/日期非空；排除基线标记行） |
| 运行期冒烟 | `scripts/mysql-schema-smoke.ts` | 自增/changes/DATETIME/LONGTEXT/回滚/FK/CHECK |
| 方言翻译 | `src/db/mysqlDialect.ts` | 单测覆盖 `datetime/date` 修饰符、`ON CONFLICT`、`julianday`、`json_each`、`CAST AS INTEGER` 等 |
| 认证/审计异步 | `src/auth.ts`、`src/rbac.ts`、`src/repositories/audit.ts` | MySQL 下登录、守卫、审计队列可用 |
| 设置读写 | `src/db/settingsCache.ts`（启动载入；同步读缓存、写缓存+串行落库） | 启动载入 + 设置页读接口冒烟 |

## 切换前必须清零

1. **仓储层同步 SQL（已清零）**：门禁 `npm run check:repo-sync-sql` 以 `scripts/repository-sync-sql-allowlist.json` 为基线，当前 **0 处 prepare / 0 个文件**（起始 425/40；含 `src/repositories` 与 `src/modules/*/repositories`，跨行 `.prepare(` 也计入）。基线已清空，新增同步 SQL 将直接阻断。MySQL 驱动下同步 `db` 是抛错代理，命中即 500。
2. **剩余未异步化的运行时点（冒烟前需完成或书面降级）**：
   - 设置页 JSON 备份恢复（SQLite 专属，MySQL 下当前明确报不支持）
   - SQLite 文件级自动备份（MySQL 下禁用，需改用 mysqldump/物理备份）
   - `src/rbac.ts` 的同步权限函数仅保留给 SQLite 单测/seed，运行时调用点已全部切到 `*Async`；新增调用必须使用异步变体。
3. **运行时人工项**：方言扫描的「运行时人工改写」已清零；`LENGTH(` 仅剩 2 处位于生成的 `db/mysqlBaseline.ts`（基线 DDL，非业务 SQL）。执行附件判空已改为 `CASE WHEN COALESCE(TRIM(attachments), '') IN ('', '[]')`，不再依赖字符/字节长度。
4. **LENGTH 语义复核**：SQLite 按字符、MySQL 按字节；当前仅用于“是否为空/是否有内容”的判断，逐点确认后放行。
5. **启动恢复**：接口用例生成、性能压测、用例生成续跑三类启动恢复均已异步化，MySQL 可执行，无同步恢复缺口。

## 2026-12-01 隔离库预演记录

两次预演均在独立库执行（`tcm_dryrun_1`、`tcm_dryrun_2`），流程：建库 → 基线 → 迁移 → 校验 → 触发器 → 启动服务 → HTTP 冒烟。

| 步骤 | 预演 1 | 预演 2 |
| --- | --- | --- |
| 基线 | 154 表 / 214 索引 / 338 外键 | 同左 |
| 数据迁移 | 154 表 / 345,260 行 / 孤儿 0 / 177.9s | 同口径（见运行日志） |
| 一致性校验 | 通过（排除 `version=0` 基线标记） | 通过 |
| 触发器 | 21 个应用成功 | 21 个应用成功 |
| 启动 | `PORT=3012 TCM_DB_DRIVER=mysql` 健康检查 200 | 同左 |
| HTTP 冒烟 | 登录、项目/概览、工作台、需求、用例、缺陷、通知、版本、覆盖、自动化、原型、接口定义、协作任务全部 200 | 同左 |

预演中修掉的真实缺陷：

- 基线缺失 `schema_migrations.checksum`（SQLite 后来加的列）→ 重新生成基线。
- 迁移脚本把 bootstrap 写入的 `version=0` 基线标记当成“目标表非空”拒绝导入 → 允许该标记后继续。
- 校验脚本把基线标记计入行数/字节数 → 排除 `version<>0`。
- 方言：`date('now','-N days')`、`date(X,'+1 day')`、`start of month`、`weekday`、嵌套 `CAST(... AS INTEGER)`、派生表缺别名、自引用 DELETE 子查询等按真实报错逐项修复。

## 切换步骤（灰度，仅在前置清零后执行）

```bash
# 0. 停机窗口 + 备份生产 SQLite（冷备）与附件目录
# 1. 空库建 MySQL 基线
TCM_MYSQL_URL=... npx tsx server/scripts/mysql-bootstrap.ts

# 2. 全量数据迁移（全新库；重跑才用 --truncate）
TCM_MYSQL_URL=... node server/scripts/migrate-sqlite-to-mysql.mjs

# 3. 一致性校验（必须通过）
TCM_MYSQL_URL=... node server/scripts/verify-mysql-migration.mjs

# 3.5 应用触发器（必须在数据迁移之后；迁移脚本会临时移除）
TCM_MYSQL_URL=... npx tsx server/scripts/mysql-apply-triggers.ts

# 4. 结构冒烟（必须全部 PASS）
TCM_MYSQL_URL=... npx tsx scripts/mysql-schema-smoke.ts

# 5. 环境变量切换（计划任务层面）：
#    TCM_DB_DRIVER=mysql
#    TCM_MYSQL_URL=mysql://.../db
#    UAC 运行 server/deploy/restart_main.ps1，按 HTTP 行为验证新旧

# 6. 观察期：保留 SQLite 冷备；异常时移除 TCM_DB_DRIVER 即回滚到 SQLite
```

## 2026-12-03 本机隔离 MySQL 核心读写冒烟

在本机临时实例（`mysqld 8.0.45`，独立 datadir，端口 3307，空库 `tcm_smoke`，root 空密码仅限本机回环）完成：

| 项 | 结果 |
| --- | --- |
| 基线建库 | 154 表 / 214 索引 / 368 条语句，0 错误 |
| 适配层联调 | `mysqlAdapter.test.ts` 2 项通过（查询/事务/嵌套拒绝/方言翻译） |
| 结构冒烟 | `mysql-schema-smoke.ts` 8 项通过（自增/changes/DATETIME/LONGTEXT/回滚/FK/CHECK/生产 SQL 形态） |
| HTTP 核心读写 | 登录、项目创建/列表/概览、需求创建/详情/体检/删除影响/删除、需求点创建/列表/更新、用例创建/列表/详情、缺陷创建/列表、版本创建/圈选、轮次创建、执行记录写入/列表、执行中维护/维护状态/撤销、导入会话/试算/提交/撤销、通知、版本统计、原型/接口用例/接口定义/自动化场景/协作迭代与任务/报告/覆盖率/测试点/工作台/AI 设置读取、MCP 工具清单与 `list_versions` 读调用 全部通过 |
| 全量数据迁移 | 源 `server/data/tcm.db` → 本机隔离库 `tcm_cutover`：154 表 / **349,807 行** / 外键孤儿 0 / 129.6s（`--batch 200 --truncate`） |
| 迁移一致性校验 | 154 张表的行数 / ID 总和 / 文本 UTF-8 字节总量 / 日期非空计数与 SQLite 完全一致 |
| 触发器 | 启动服务自动应用 **21** 个 MySQL 触发器成功 |
| 迁移数据只读冒烟 | 登录 admin、5 个项目、需求/需求点/体检、395 条用例与详情、缺陷、版本/统计/版本详情/轮次、覆盖率、报告、自动化、原型、接口用例、协作迭代/任务、工作台、AI 设置、MCP 工具清单与 `list_versions` 全部通过 |
| 迁移数据完整写冒烟 | 在真实数据上新建项目/需求/需求点、更新点、用例、缺陷、版本/圈选/轮次、执行记录、执行中维护/撤销、导入提交/撤销、需求删除；存量编号序列（用例 62419、缺陷 BUG-00268、版本 30、轮次 26、记录 15780）均正常递增 |

### 备份 / 回滚演练（mysqldump）

- 备份：`mysqldump --default-character-set=utf8mb4 --hex-blob --single-transaction --triggers --routines --set-gtid-purged=OFF <db> > backup.sql`
- 恢复：`mysql --default-character-set=utf8mb4 <db_restore> < backup.sql`
- 实测：624MB 备份 → 新库恢复成功；154 表 / 349,851 行 / 行数差异 0，`users/cases/projects/requirements/requirement_points/versions/rounds` 的 `CHECKSUM TABLE` 与源库一致。
- **必须带 `--default-character-set=utf8mb4` 与 `--hex-blob`**：否则恢复在 `ai_chunks` 的 LONGTEXT/BLOB 行报 `Unknown command`（编码与二进制转义不一致）。

冒烟发现并修复的缺陷：
- `parent_id IS ?`、`endpoint_id IS ?`（SQLite 的 NULL 安全比较）在 MySQL 不支持，已改为 `COALESCE(col, 0) = COALESCE(?, 0)`（`repositories/modules.ts` 2 处、`repositories/rounds.ts` 1 处）。
- 迁移前结构对照发现 MySQL 基线缺 `schema_migrations.checksum_scheme` 列；已从当前 SQLite 最终结构重生成 `docs/mysql-schema.sql` 与 `src/db/mysqlBaseline.ts`，迁移随即通过。
- 迁移批大小 500 会超过 `max_allowed_packet`（64MB）导致连接关闭，`--batch 200` 是已验证安全值。

## 2026-12-04 生产切换执行记录（已完成）

- 目标库：远程 MySQL 8.0.29 `<数据库地址> / <库名>`（utf8mb4，服务端时区 CST/+08:00，与本地墙钟时间一致）。
- 冷备：`server/data/backups-migration/tcm-pre-mysql-20261204054024.db`（685MB，integrity ok，157 表）。先停任务再备份，避免 WAL 未 checkpoint 事务漏迁。
- 迁移：基线 154 表 / 214 索引 → 数据 154 表 / 351,342 行 / 外键孤儿 0 / 158s（`--batch 200 --truncate`）→ 一致性校验通过（行数、ID 总和、文本 UTF-8 字节、日期非空全等）→ 21 触发器 → 结构冒烟 8 项。
- 运行配置：`<部署目录>\start_server.cmd` 增加 `TCM_DB_DRIVER=mysql` 与 `TCM_MYSQL_URL`；启动日志出现「MySQL 驱动：已停用 SQLite 文件级自动备份」即确认驱动生效。凭据只落在该部署脚本，不进仓库。
- 验收冒烟：登录、项目/概览、用例 39,050、需求、缺陷 227、版本、覆盖率 1,350 点、报告、原型、接口用例、通知 466 全部 200；需求点创建/更新/删除落库 MySQL，SQLite 侧无对应行。

切换中修掉的问题：

- **S4U 任务下 cmd 代码页不是 936**：`.cmd` 里的中文仓库路径 `cd /d` 失败，node 落到 `<部署目录>` 报 `Cannot find module ...\dist\index.js`。改为 ASCII 联接点 `<部署联接点>` → 仓库根，`cd /d <部署联接点>\server`。**该联接点是生产启动依赖，仓库搬家后必须重建**（`New-Item -ItemType Junction`）。
- `modules/ai/repositories/aiVectorJobs.ts` 残留 `embedding_model IS NOT ?`（SQLite NULL 安全比较），MySQL 报 `ER_PARSE_ERROR 1064`，RAG 调度失败；改为 `COALESCE(embedding_model, '') <> COALESCE(?, '')`。

已知遗留（本次未改）：

- `user_role_assignments` 唯一键含可空 `scope_id`，MySQL 与 SQLite 都把 NULL 视为互不相等，`INSERT OR IGNORE ... scope_id = NULL` 每次启动都会新增一行。当前 admin/system 重复授权 22,255 条（预存量，非本次引入）。建议后续加迁移：去重 + 把 `scope_id` 规范为 0 或增加生成列唯一键。
- MySQL 下没有自动 DB 备份（SQLite 文件备份已禁用），需另配 mysqldump 定时任务。

## P0 切换窗口方案（草案）

- **前置门禁**：仓储同步 SQL 清零；上表未异步化业务域全部完成或书面降级；两次预演复跑通过；`npm run verify` 全绿。
- **窗口建议**：低峰期 2 小时。前 30 分钟备份与迁移，30 分钟校验/触发器/冒烟，30 分钟切流观察，30 分钟回滚余量。
- **责任人**：执行人 + 复核人各 1；切换与回滚命令预先演练。
- **监控**：`/health`、HTTP 5xx、审计日志写入、RAG 脏队列、飞书/企微事件 outbox、任务表 running 残留。
- **回滚触发**：5xx 连续超阈值、核心页面不可用、数据校验失败、触发器异常。回滚=移除 `TCM_DB_DRIVER` 并重启；窗口内 MySQL 新写入按业务确认是否补录。
- **当前结论**：2026-12-04 已按本方案完成生产切换（见上节执行记录），SQLite 冷备保留观察期。已知降级：MySQL 下 JSON 备份/恢复暂不支持（用 mysqldump），SQLite 文件级自动备份在 MySQL 驱动下禁用。

## 回滚

- 应用回滚：删除/置空 `TCM_DB_DRIVER`，重启即回到 SQLite（切换窗口内写入 MySQL 的变更需按业务确认补录）。
- 数据回滚：以切换前 SQLite 冷备为准；切驱动后不要在同一窗口内双向写入。

## 已知限制

- 基线由当前 SQLite 最终结构生成；后续结构变更必须同时更新基线生成物并走等价性测试。
- 触发器必须在数据迁移之后应用：迁移脚本会临时移除，避免历史数据灌脏队列/重复推送通知。
- 数据迁移完成后需对知识库做一次全量索引重建（触发器只覆盖后续变更），否则历史内容的向量索引为空。
- 多行 upsert 的 `changes` 无法精确还原 SQLite 口径，相关调用方需按业务键回查。
