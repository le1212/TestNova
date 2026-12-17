# SQLite → MySQL 方言改写清单

> 由 `server/scripts/scan-sqlite-dialect.mjs` 自动生成，请勿手改。
> 阶段 2 每完成一类构造的改写，重跑扫描器核对；数字归零并配合真实 MySQL 联调后才算完成。

## 总览

| 构造 | 出现次数 | 涉及文件数 |
| --- | ---: | ---: |
| ON CONFLICT（→ ON DUPLICATE KEY UPDATE） | 40 | 21 |
| INSERT OR REPLACE（→ REPLACE INTO / upsert） | 4 | 4 |
| INSERT OR IGNORE（→ INSERT IGNORE 或 ON DUPLICATE KEY） | 76 | 28 |
| RETURNING（MySQL 不支持，改 lastInsertId 或回查） | 4 | 4 |
| json_each（→ JSON_TABLE） | 1 | 1 |
| json_extract（→ JSON_EXTRACT / ->>） | 4 | 2 |
| datetime('now',…)（→ NOW() / CURRENT_TIMESTAMP） | 341 | 92 |
| strftime(（→ DATE_FORMAT） | 0 | 0 |
| AUTOINCREMENT（→ AUTO_INCREMENT） | 147 | 60 |
| PRAGMA（MySQL 无对应，逐条人工处理） | 23 | 14 |
| COLLATE NOCASE（→ 大小写不敏感排序规则或 LOWER()） | 2 | 2 |
| WITHOUT ROWID（→ 普通 InnoDB 表） | 1 | 1 |
| GLOB（→ REGEXP / LIKE BINARY） | 1 | 1 |
| lastInsertRowid 回查（MySQL 冲突更新路径不可靠，逐点核对） | 151 | 57 |

## 明细（按次数倒序）

### ON CONFLICT（→ ON DUPLICATE KEY UPDATE）

| 文件 | 次数 |
| --- | ---: |
| `repositories/aiTools.ts` | 6 |
| `repositories/aiCapabilities.ts` | 5 |
| `repositories/notifications.ts` | 4 |
| `db/mysqlDialect.ts` | 3 |
| `repositories/automation.ts` | 3 |
| `repositories/coverage.ts` | 2 |
| `repositories/feishu.ts` | 2 |
| `repositories/requirements.ts` | 2 |
| `db/index.ts` | 1 |
| `db/mysql.ts` | 1 |
| `db/settingsCache.ts` | 1 |
| `repositories/aiRag.ts` | 1 |
| `repositories/execution.ts` | 1 |
| `repositories/executionWrite.ts` | 1 |
| `repositories/extractionTasks.ts` | 1 |
| `repositories/gitlab.ts` | 1 |
| `repositories/organizations.ts` | 1 |
| `repositories/regression.ts` | 1 |
| `repositories/settings.ts` | 1 |
| `repositories/skills.ts` | 1 |
| `repositories/versions.ts` | 1 |

### INSERT OR REPLACE（→ REPLACE INTO / upsert）

| 文件 | 次数 |
| --- | ---: |
| `db/mysqlDialect.ts` | 1 |
| `repositories/aiOptimizations.ts` | 1 |
| `repositories/gitlab.ts` | 1 |
| `repositories/regression.ts` | 1 |

### INSERT OR IGNORE（→ INSERT IGNORE 或 ON DUPLICATE KEY）

| 文件 | 次数 |
| --- | ---: |
| `db/migrations/044-ai-chunk-dirty-queue.ts` | 20 |
| `repositories/defects.ts` | 12 |
| `rbac.ts` | 5 |
| `repositories/notifications.ts` | 4 |
| `db/migrations/046-api-case-knowledge-source.ts` | 3 |
| `db/migrations/006-round-cases.ts` | 2 |
| `db/migrations/027-case-endpoint-dimension.ts` | 2 |
| `db/seed.ts` | 2 |
| `repositories/caseEndpoints.ts` | 2 |
| `repositories/cases.ts` | 2 |
| `repositories/feishu.ts` | 2 |
| `repositories/rounds.ts` | 2 |
| `repositories/versions.ts` | 2 |
| `repositories/wecom.ts` | 2 |
| `db/migrations/010-execution-workbench.ts` | 1 |
| `db/migrations/022-automation-assets.ts` | 1 |
| `db/migrations/030-defect-attachments.ts` | 1 |
| `db/migrations/047-api-case-knowledge-backfill.ts` | 1 |
| `db/migrations/083-automation-scenario-domain.ts` | 1 |
| `db/mysqlDialect.ts` | 1 |
| `repositories/automation.ts` | 1 |
| `repositories/caseImportAi.ts` | 1 |
| `repositories/caseReview.ts` | 1 |
| `repositories/gitlab.ts` | 1 |
| `repositories/projects.ts` | 1 |
| `repositories/regression.ts` | 1 |
| `repositories/settings.ts` | 1 |
| `repositories/testpoints.ts` | 1 |

### RETURNING（MySQL 不支持，改 lastInsertId 或回查）

| 文件 | 次数 |
| --- | ---: |
| `db/mysql.ts` | 1 |
| `db/mysqlDialect.ts` | 1 |
| `repositories/gitlab.ts` | 1 |
| `services/gitlab/sync.ts` | 1 |

### json_each（→ JSON_TABLE）

| 文件 | 次数 |
| --- | ---: |
| `repositories/aiToolsQuery.ts` | 1 |

### json_extract（→ JSON_EXTRACT / ->>）

| 文件 | 次数 |
| --- | ---: |
| `repositories/defects.ts` | 2 |
| `repositories/notifications.ts` | 2 |

### datetime('now',…)（→ NOW() / CURRENT_TIMESTAMP）

| 文件 | 次数 |
| --- | ---: |
| `db/schema/ai.ts` | 19 |
| `repositories/aiTools.ts` | 17 |
| `repositories/aiVectorJobs.ts` | 15 |
| `db/migrations/014-rbac.ts` | 14 |
| `db/schema/core.ts` | 14 |
| `db/schema/defects.ts` | 13 |
| `db/migrations/088-gitlab-regression.ts` | 11 |
| `db/migrations/083-automation-scenario-domain.ts` | 10 |
| `db/schema/automation.ts` | 10 |
| `db/schema/execution.ts` | 10 |
| `db/schema/requirements.ts` | 9 |
| `repositories/aiCapabilities.ts` | 9 |
| `repositories/defects.ts` | 7 |
| `repositories/feishu.ts` | 7 |
| `db/migrations/022-automation-assets.ts` | 6 |
| `db/migrations/063-wechat-bot.ts` | 6 |
| `db/migrations.ts` | 5 |
| `db/migrations/067-feishu-bot.ts` | 5 |
| `db/migrations/069-wecom-bot.ts` | 5 |
| `repositories/aiWorkTasks.ts` | 5 |
| `repositories/regression.ts` | 5 |
| `db/migrations/010-execution-workbench.ts` | 4 |
| `db/migrations/011-automation-writeback.ts` | 4 |
| `db/migrations/020-automation-closure.ts` | 4 |
| `db/migrations/116-performance-k6.ts` | 4 |
| `db/migrations/121-mock-service.ts` | 4 |
| `repositories/gitlab.ts` | 4 |
| `repositories/notifications.ts` | 4 |
| `repositories/prototypes.ts` | 4 |
| `repositories/requirements.ts` | 4 |
| `repositories/wecom.ts` | 4 |
| `db/migrations/040-requirement-annotations.ts` | 3 |
| `db/migrations/065-wechat-binding-scope.ts` | 3 |
| `db/migrations/076-prototypes.ts` | 3 |
| `db/migrations/118-organizations.ts` | 3 |
| `db/migrations/123-case-review.ts` | 3 |
| `db/schema/apiTest.ts` | 3 |
| `db/schema/collaboration.ts` | 3 |
| `repositories/coverage.ts` | 3 |
| `repositories/executionWrite.ts` | 3 |
| `db/migrations/015-defect-node-assignments.ts` | 2 |
| `db/migrations/023-case-collaboration.ts` | 2 |
| `db/migrations/032-test-point-traceability.ts` | 2 |
| `db/migrations/035-automation-sessions.ts` | 2 |
| `db/migrations/036-requirement-scenarios.ts` | 2 |
| `db/migrations/049-case-import-sessions.ts` | 2 |
| `db/migrations/055-version-risks.ts` | 2 |
| `db/migrations/062-requirement-point-polish.ts` | 2 |
| `db/migrations/072-doc-summary.ts` | 2 |
| `db/migrations/103-requirement-coverage-audit.ts` | 2 |
| `db/migrations/104-requirement-coverage-dispositions.ts` | 2 |
| `db/migrations/107-mcp-oauth.ts` | 2 |
| `db/migrations/111-execution-backfill-drafts.ts` | 2 |
| `db/migrations/117-api-definitions.ts` | 2 |
| `db/migrations/126-defect-lifecycle-enhancements.ts` | 2 |
| `db/migrations/129-automation-schedules.ts` | 2 |
| `db/mysqlDialect.ts` | 2 |
| `repositories/aiTodos.ts` | 2 |
| `repositories/importRoutes.ts` | 2 |
| `repositories/requirementPointQueries.ts` | 2 |
| `auth.ts` | 1 |
| `db/migrations/001-recover-running-tasks.ts` | 1 |
| `db/migrations/009-data-integrity.ts` | 1 |
| `db/migrations/027-case-endpoint-dimension.ts` | 1 |
| `db/migrations/037-ai-chat-images.ts` | 1 |
| `db/migrations/048-requirement-annotation-attachments.ts` | 1 |
| `db/migrations/050-api-case-folder-registry.ts` | 1 |
| `db/migrations/058-requirement-structure-cache.ts` | 1 |
| `db/migrations/059-requirement-fixplan-cache.ts` | 1 |
| `db/migrations/066-wechat-binding-multi.ts` | 1 |
| `db/migrations/070-wecom-multi-projects.ts` | 1 |
| `db/migrations/073-decision-runs.ts` | 1 |
| `db/migrations/074-case-ai-suggestions.ts` | 1 |
| `db/migrations/079-proto-vision-integration.ts` | 1 |
| `db/migrations/091-point-path-mappings.ts` | 1 |
| `db/migrations/099-execution-case-maintenance-logs.ts` | 1 |
| `db/migrations/100-test-point-design-structure.ts` | 1 |
| `db/migrations/101-ai-runtime-controls.ts` | 1 |
| `db/migrations/108-mcp-oauth-tokens.ts` | 1 |
| `db/migrations/112-ai-usage-log.ts` | 1 |
| `db/migrations/115-notification-preferences.ts` | 1 |
| `db/migrations/127-open-api-keys.ts` | 1 |
| `db/schema/platform.ts` | 1 |
| `db/seed.ts` | 1 |
| `db/time.ts` | 1 |
| `repositories/aiOptimizations.ts` | 1 |
| `repositories/aiRag.ts` | 1 |
| `repositories/automation.ts` | 1 |
| `repositories/requirementPoints.ts` | 1 |
| `repositories/settings.ts` | 1 |
| `repositories/skills.ts` | 1 |
| `repositories/versions.ts` | 1 |

### AUTOINCREMENT（→ AUTO_INCREMENT）

| 文件 | 次数 |
| --- | ---: |
| `db/schema/ai.ts` | 12 |
| `db/migrations/088-gitlab-regression.ts` | 9 |
| `db/schema/automation.ts` | 9 |
| `db/schema/core.ts` | 9 |
| `db/migrations/014-rbac.ts` | 7 |
| `db/migrations/083-automation-scenario-domain.ts` | 6 |
| `db/schema/defects.ts` | 6 |
| `db/schema/execution.ts` | 6 |
| `db/schema/requirements.ts` | 5 |
| `db/migrations/010-execution-workbench.ts` | 4 |
| `db/migrations/063-wechat-bot.ts` | 4 |
| `db/migrations/020-automation-closure.ts` | 3 |
| `db/migrations/067-feishu-bot.ts` | 3 |
| `db/migrations/069-wecom-bot.ts` | 3 |
| `db/migrations/076-prototypes.ts` | 3 |
| `db/schema/collaboration.ts` | 3 |
| `db/migrations.ts` | 2 |
| `db/migrations/011-automation-writeback.ts` | 2 |
| `db/migrations/022-automation-assets.ts` | 2 |
| `db/migrations/023-case-collaboration.ts` | 2 |
| `db/migrations/036-requirement-scenarios.ts` | 2 |
| `db/migrations/040-requirement-annotations.ts` | 2 |
| `db/migrations/107-mcp-oauth.ts` | 2 |
| `db/migrations/116-performance-k6.ts` | 2 |
| `db/migrations/121-mock-service.ts` | 2 |
| `db/migrations/123-case-review.ts` | 2 |
| `db/schema/apiTest.ts` | 2 |
| `db/migrations/009-data-integrity.ts` | 1 |
| `db/migrations/015-defect-node-assignments.ts` | 1 |
| `db/migrations/027-case-endpoint-dimension.ts` | 1 |
| `db/migrations/030-defect-attachments.ts` | 1 |
| `db/migrations/032-test-point-traceability.ts` | 1 |
| `db/migrations/037-ai-chat-images.ts` | 1 |
| `db/migrations/048-requirement-annotation-attachments.ts` | 1 |
| `db/migrations/049-case-import-sessions.ts` | 1 |
| `db/migrations/050-api-case-folder-registry.ts` | 1 |
| `db/migrations/055-version-risks.ts` | 1 |
| `db/migrations/056-requirement-extraction-tasks.ts` | 1 |
| `db/migrations/058-requirement-structure-cache.ts` | 1 |
| `db/migrations/059-requirement-fixplan-cache.ts` | 1 |
| `db/migrations/062-requirement-point-polish.ts` | 1 |
| `db/migrations/065-wechat-binding-scope.ts` | 1 |
| `db/migrations/073-decision-runs.ts` | 1 |
| `db/migrations/074-case-ai-suggestions.ts` | 1 |
| `db/migrations/079-proto-vision-integration.ts` | 1 |
| `db/migrations/091-point-path-mappings.ts` | 1 |
| `db/migrations/092-automation-run-items-fk-repair.ts` | 1 |
| `db/migrations/099-execution-case-maintenance-logs.ts` | 1 |
| `db/migrations/103-requirement-coverage-audit.ts` | 1 |
| `db/migrations/104-requirement-coverage-dispositions.ts` | 1 |
| `db/migrations/105-case-generation-batches.ts` | 1 |
| `db/migrations/108-mcp-oauth-tokens.ts` | 1 |
| `db/migrations/111-execution-backfill-drafts.ts` | 1 |
| `db/migrations/112-ai-usage-log.ts` | 1 |
| `db/migrations/117-api-definitions.ts` | 1 |
| `db/migrations/118-organizations.ts` | 1 |
| `db/migrations/126-defect-lifecycle-enhancements.ts` | 1 |
| `db/migrations/127-open-api-keys.ts` | 1 |
| `db/migrations/129-automation-schedules.ts` | 1 |
| `db/schema/platform.ts` | 1 |

### PRAGMA（MySQL 无对应，逐条人工处理）

| 文件 | 次数 |
| --- | ---: |
| `db/connection.ts` | 7 |
| `db/migrations.ts` | 2 |
| `db/migrations/053-requirement-codes.ts` | 2 |
| `services/settings.ts` | 2 |
| `db/migrations/029-api-case-folders.ts` | 1 |
| `db/migrations/041-api-case-scripts.ts` | 1 |
| `db/migrations/052-defect-soft-delete.ts` | 1 |
| `db/migrations/056-requirement-extraction-tasks.ts` | 1 |
| `db/migrations/057-import-structure-tasks.ts` | 1 |
| `db/migrations/084-automation-run-notification.ts` | 1 |
| `db/migrations/092-automation-run-items-fk-repair.ts` | 1 |
| `db/migrationUtils.ts` | 1 |
| `repositories/settings.ts` | 1 |
| `services/backup.ts` | 1 |

### COLLATE NOCASE（→ 大小写不敏感排序规则或 LOWER()）

| 文件 | 次数 |
| --- | ---: |
| `db/mysqlDialect.ts` | 1 |
| `repositories/modules.ts` | 1 |

### WITHOUT ROWID（→ 普通 InnoDB 表）

| 文件 | 次数 |
| --- | ---: |
| `db/migrations/044-ai-chunk-dirty-queue.ts` | 1 |

### GLOB（→ REGEXP / LIKE BINARY）

| 文件 | 次数 |
| --- | ---: |
| `db/mysqlDialect.ts` | 1 |

### lastInsertRowid 回查（MySQL 冲突更新路径不可靠，逐点核对）

| 文件 | 次数 |
| --- | ---: |
| `repositories/cases.ts` | 12 |
| `db/async.ts` | 7 |
| `repositories/gitlab.ts` | 7 |
| `repositories/prototypes.ts` | 7 |
| `repositories/automationRuns.ts` | 6 |
| `repositories/defects.ts` | 6 |
| `repositories/requirementAnnotations.ts` | 6 |
| `db/seed.ts` | 5 |
| `repositories/aiCapabilities.ts` | 5 |
| `db/migrations/022-automation-assets.ts` | 4 |
| `db/migrations/083-automation-scenario-domain.ts` | 4 |
| `repositories/executionWrite.ts` | 4 |
| `repositories/projects.ts` | 4 |
| `repositories/requirementPoints.ts` | 4 |
| `db/mysql.ts` | 3 |
| `repositories/collaboration.ts` | 3 |
| `repositories/executionAccess.ts` | 3 |
| `repositories/modules.ts` | 3 |
| `db/migrations/008-module-hierarchy.ts` | 2 |
| `repositories/aiTools.ts` | 2 |
| `repositories/aiToolsWrite.ts` | 2 |
| `repositories/aiWorkTasks.ts` | 2 |
| `repositories/apitest.ts` | 2 |
| `repositories/automation.ts` | 2 |
| `repositories/caseImport.ts` | 2 |
| `repositories/caseImportAi.ts` | 2 |
| `repositories/mcpTools.ts` | 2 |
| `repositories/mock.ts` | 2 |
| `repositories/openapi.ts` | 2 |
| `repositories/performance.ts` | 2 |
| `repositories/regression.ts` | 2 |
| `repositories/requirementComments.ts` | 2 |
| `repositories/requirementDocuments.ts` | 2 |
| `repositories/requirements.ts` | 2 |
| `repositories/requirementScenarios.ts` | 2 |
| `repositories/settings.ts` | 2 |
| `repositories/versions.ts` | 2 |
| `ai/capabilities/caseInsight.ts` | 1 |
| `repositories/aiAttachments.ts` | 1 |
| `repositories/aiVectorJobs.ts` | 1 |
| `repositories/automationLaunch.ts` | 1 |
| `repositories/automationSchedule.ts` | 1 |
| `repositories/caseReview.ts` | 1 |
| `repositories/decisionRuns.ts` | 1 |
| `repositories/defectComments.ts` | 1 |
| `repositories/extractionTasks.ts` | 1 |
| `repositories/importRoutes.ts` | 1 |
| `repositories/mcp.ts` | 1 |
| `repositories/notifications.ts` | 1 |
| `repositories/organizations.ts` | 1 |
| `repositories/reports.ts` | 1 |
| `repositories/rounds.ts` | 1 |
| `repositories/skills.ts` | 1 |
| `repositories/testpoints.ts` | 1 |
| `repositories/wecom.ts` | 1 |
| `repositories/zentao.ts` | 1 |
| `services/automation.ts` | 1 |

## 运行时人工改写（不含 migrations）

> 这些构造无法在适配层安全翻译，切 MySQL 前必须逐点改写。`julianday`/`date`/`json_each`/`datetime('now')`/`ON CONFLICT`/`INSERT OR IGNORE` 已由 `src/db/mysqlDialect.ts` 覆盖，并有 `scripts/mysql-schema-smoke.ts` 集成验证。

| 构造 | 出现次数 | 涉及文件数 |
| --- | ---: | ---: |
| RETURNING（MySQL 不支持） | 0 | 0 |
| GLOB（→ REGEXP，大小写敏感差异需核对） | 0 | 0 |
| LENGTH( 字符/字节语义差异（SQLite 字符 vs MySQL 字节） | 3 | 2 |

### LENGTH( 字符/字节语义差异（SQLite 字符 vs MySQL 字节）

| 文件 | 次数 |
| --- | ---: |
| `db/mysqlBaseline.ts` | 2 |
| `repositories/execution.ts` | 1 |

## 已知全局约束

- 占位符：SQLite 与 mysql2 都用 `?`，无需改。
- `changes` 口径：连接池必须开启 FOUND_ROWS，同值 UPDATE 才按匹配行数返回（见 `src/db/mysql.ts`）。
- `lastInsertRowid`：MySQL 仅在普通 INSERT 后可靠；upsert 冲突更新禁止回查（AGENTS.md 既有禁令）。
- 触发器：SQLite 触发器（含 RAG 脏队列）需按 MySQL 语法重写，且 MySQL 触发器不能修改同表。
- 时间：SQLite 存本地时间字符串；MySQL 会话时区需统一 +08:00，DATETIME 按 `dateStrings` 读回。
- 唯一索引大小写：库排序规则为 `utf8mb4_general_ci`（大小写不敏感），迁移前需扫描 projects.code / users.username 等唯一键的存量重复。
- 本清单按源码文本统计，包含注释与字符串字面量；改写前按文件人工复核，避免把说明文字当 SQL。
