# 分层架构迁移进度

目标与规则见 [ADR-0002](adr/0002-layered-architecture.md)。门禁：`npm run check:architecture`（`npm run verify` 已包含）。

## 目标

```text
routes/        HTTP 适配：鉴权、参数、响应；禁止 SQL / asyncDb / repository 直接导入
  ↓
services/      用例编排、事务、审计；禁止 SQL
  ↓
repositories/  只放 SQL 与行映射（接收 AsyncQueryable）
  ↓
db/            连接、asyncDb、migrations
```

## 当前进度（阶段 1：技术分层，已完成）

- 存量基线：`scripts/architecture-allowlist.json`（技术分层起始 193 个文件，已清零）
- 已完成域：organizations、skills、workspace、reports、caseReviews、testpoints、mock（含 mockInvoke）、openapi、mcp、requirements、notifications、stats、execution（主管路与子路由）、performance、versions、projects、gitlab、automation、defects、settings、cases、prototypes、feishu、wecom
- `services/` 70 个迁移文件全部完成；`ai/` 39、`mcpServer/` 8、`bot/feishu/wecom` 5、全部 routes 子模块均已完成 SQL 下沉
- `npm run check:architecture`：技术分层 0 违规；`npm run check:duplication`：0 阻断（仓储重复 SQL / 同体函数 / 重复 import）
- `npm run check:code-health`：通过（超限文件只减不增、无新增环）

## 阶段 2：模块化单体（进行中）

目标与规则见 [ADR-0004](adr/0004-modular-monolith.md)。新增门禁规则（2026-12-01）：

- `modules/<d>/routes*` 禁 SQL/prepare/asyncDb/repositories 导入
- `modules/<d>/services/**` 禁 SQL/prepare/asyncDb.get|all|run（允许 tx）、禁 import routes
- `modules/<d>/domain/**` 禁 koa/db/asyncDb/repositories/services（纯领域层）
- `modules/<d>/repositories/**` 禁 routes/services/koa 导入
- 跨模块只允许 `modules/<b>/index`；模块必须有 `index.ts` 且禁止 `export *`
- 全局 `services/**` 新增 `services.routes-import` 规则（此前不可见）

基线现状：`architecture-allowlist.json` 剩 **2** 个文件（`caseReview`、`caseUpdate`），均为 `services.routes-import`；缺陷相关 5 个已随样板迁移清零（`defectComment`、`defectImport`、`defectRegression`、`projectMember`、`zentaoSyncOrchestrator`）。

首批样板：**缺陷域 `modules/defects`** 已完成首轮落地（`index.ts` 为唯一 public API，`routes/` 经 `services/index.ts` 取用例，不再回引模块 index；模块内 `domain/` 承载标签、工作流与快照）。后续按「用例 → 执行 → 需求 → 接口测试 → 自动化 → 设置」逐域迁移。

## 剩余收尾

1. ~~全量 `npm run verify` 通过~~（当前十项门禁全绿：两端 tsc、分层、重复定义、未使用变量、前端分层、代码健康、全量测试、双端构建）
2. 更新架构与代码健康文档基线（已完成）
3. 重复审计中“同名不同义”提示项的命名收敛（不阻断，按需）
4. ~~缺陷域模块化样板~~（首轮完成）；后续随各域迁移继续 `--prune` 基线


## 完成标准

- `npm run check:architecture` 技术分层基线归零，模块规则 0 新增违规
- 新增/修改代码 routes 中 SQL 与 asyncDb 为 0；services 不再 import routes
- 每个迁移域有 repository/service 回归测试
- `npm run verify` 十项全绿

## 阶段 2 进展：缺陷域样板（2026-12-01）

已完成：
- `server/src/modules/defects/`：`index.ts`（显式 public API，含 router）+ `routes.ts`/`routes/*`（原 `routes/defects*` 整体迁入）+ `domain/{workflow,labels,snapshot,fields}.ts` + `services/{shared,create,lifecycle,query,integrations,comments,regression,zentao,zentaoOrchestrator,detail}.ts`。
- 原 `services/defects.ts`（1734 行 / 74 导出）按用例边界拆成 5 个服务文件（均 <600 行、导出 ≤30），原文件删除。
- 适配层改为经 public API 取用例：`ai/{tools,writeTools,reportAnalysis,capabilities/defect*}`、`mcpServer/tools/{write,operations}`、`bot/agent_runner`、`routes/execution/caseDefect`。
- 路由与测试改为从 `modules/defects/index.js` 取 router/服务；`routes/defects/helpers.ts` 保留为模块内路由门面。
- 消除服务层反向依赖路由：`defectComment/defectRegression/zentaoSync*` 迁入模块；`defectImport` 改走 `services/defectIdentity.ts` 过渡转发。
- 缺陷域 42 个测试通过（workflow/comment/lifecycle/import/audit/layeredDefects/decisionRoutes/queryTool）。

未完成（下一批）：
- `repositories/defects.ts`（1596 行 / 120 导出）尚未拆入 `modules/defects/repositories/`；当前模块服务仍经全局仓储过渡。
- 过渡转发器：`repositories/defects.ts`、`services/defectWorkflow.ts`、`services/defectIdentity.ts`，只减不增，仓储拆分完成后一并删除。

### 缺陷仓储拆分（2026-12-01 批次 1 完成）

- `repositories/defects.ts`（1596 行 / 120 导出）按连续区间拆入 `modules/defects/repositories/`：`types/sql/base/links/resources/analytics/detail/importSync`（6 个主体文件 180-274 行）。
- 模块服务统一改经 `modules/defects/repositories/index.js` 取数；模块 public index 不暴露仓储。
- 全局 `repositories/defects.ts` 改为过渡转发，承接 6 个模块外调用方（ai/mcp/reportDocx/defectImport）。
- 验证：tsc、架构/前端/健康门禁、重复审计、43 个缺陷测试、server build 全绿。

### 用例域后端（2026-12-01 批次 2a 完成）

- 新增 `server/src/modules/cases/`：`index.ts`（显式 public API + router）、`routes.ts`/`routes/*`、`services/{shared,query,lifecycle,comments,detail,importAi,executability,improve,transfer,update}.ts`、`repositories/{types,base,detail,update}.ts`。
- 原 `services/cases.ts`（831 行/40 导出）删除；`services/caseUpdate.ts` 与 `repositories/caseUpdate.ts` 迁入模块并留全局转发（新登记 2 个过渡转发器）。
- 全局 `repositories/cases.ts` 保留 API 用例/定义与生成任务同步 SQL，并转发模块用例核心仓储（登记为过渡转发器）。
- `services/caseReview.ts`/`caseUpdate.ts` 的 `services.routes-import` 违规清零，`architecture-allowlist.json` 归零。
- 验证：tsc、架构 0、code-health 环 0、重复审计 0 阻断、167 个用例域相关测试通过、server build 通过。
- 未做：`caseImport` 导入管线与生成/评审子域仍为全局；前端用例域切片见批次 2b。

### 用例域前端（2026-12-01 批次 2b 完成）

- `entities/case` 扩展（`caseFilterParams`、文本工具、粘贴解析）。
- 新增切片：`features/case-{create? 无,editor,executability,improve,insight,navigation,collaboration,transfer,execute,picker,review}`、`widgets/case-library`、`widgets/case-detail`、`widgets/import-wizard`（通用导入向导从 components 迁出）。
- `pages/cases/{index,detail,editor}.tsx`、`pages/case-reviews/[id].tsx` 只装配；删除 `pages/Cases.tsx`、`CaseDetail.tsx`、`CaseEditorPage.tsx`、`CaseReview.tsx` 与 `features/cases/*`、9 个用例相关 components。
- HTTP 全部收口到切片 `api/`；`STATUS_LABELS` 等状态文案复用 `entities/case`。
- 验证：web tsc、前端门禁基线 115→97、code-health 通过（环 0）、重复审计 0 阻断、web build 通过。
- 未做：`ImportWizard` 的字段映射弹层仍单文件 477 行（>400 阈值？实际 477，属 widget 600 阈值内）；`CaseLibraryPicker` 已拆到 381。

### 执行域后端（2026-12-01 批次 3a 完成）

- 新增 `server/src/modules/execution/`：`index.ts`（显式 public API + router + 附件读取助手）、`routes.ts`/`routes/*`、`services/{core,recordWrite,query,backfill,caseMaintenance,instructionMaintain,access}.ts`、`repositories/{core,query,write}.ts`。
- 附件上传基建（multer 落盘/守卫/命名）下沉到 `server/src/http/attachmentUpload.ts`，供执行、缺陷、原型、批注共用，消除 `defects ↔ execution` 跨模块环。
- 全局过渡转发器新增：`repositories/execution.ts`、`executionQuery.ts`、`executionWrite.ts`；`services/executionAccess.ts` 迁入模块（转发全局执行访问仓储）。
- 验证：server tsc、架构 0、code-health 环 0、重复审计 0 阻断、53 个执行域测试通过。
- 未做：轮次域（rounds/roundWrite/roundSchedule）暂留全局，由后续版本/轮次批次迁移；`scenarioRunner` 属自动化域。

### 执行域前端（2026-12-01 批次 3b 完成）

- `widgets/execution-workbench`（api/config/model×2/ui×5，主文件 39 行）+ `features/execution-case`、`features/execution-case-maintain`（维护弹窗 589→335）、`features/execution-case-batch`；`pages/execute/[roundId].tsx` 只装配，旧 `pages/Execute.tsx`(1544) 与 `features/execution/*` 删除。
- 执行域 HTTP（15+1 upload）全部收口 `api/workbenchClient.ts`；结果标签复用 `entities/execution`。
- 验证：web tsc、前端门禁 97→92、code-health 通过（环 0）、重复审计 0 阻断、web build 20.5s。

### 需求域后端（2026-12-01 批次 4a 完成）

- 新增 `server/src/modules/requirements/`：`index.ts`（显式 public API：router + 分析陈旧标记助手）、`routes.ts`/`routes/*`（11 个子路由 + fixplan）、`services/*`（文档/需求点/场景/评审/批注/导入/纠偏共 30 个用例文件）、`repositories/*`（8 个仓储 + 模块内 barrel）。
- 原 `routes/requirements.ts`、`routes/requirements/*`、`services/requirements.ts`、`services/requirements/*`、`services/requirement*.ts`、`repositories/requirement*.ts` 共 51 个文件整体迁入模块；`server/src/index.ts` 改指模块 public API。
- 旧路径保留 24 个单行过渡转发器（仓储 4、服务 20；`services/requirements/staleness` 由 AI 能力改走模块 index 后删除）；均已登记 `TRANSITIONAL_FORWARDERS`。
- 验证：server tsc、架构 0 违规、code-health 环 0、重复审计 0 阻断、126 个需求域测试通过；全量服务端测试 888 / 884 pass / 0 fail / 4 skip。
- 未做：`fixplan.ts` 迁移后仍 807 行（存量超限基线按路径改名保留），纠偏计划拆分列为后续小批；25 个转发器待调用方改指模块 public API 后删除。

### 需求域前端（2026-12-01 批次 4b 完成）

- 新增 `entities/requirement`（类型、常量、章节解析、markdownLite、工作台脏标记、AI 客户端、`AiSections`、用例生成/提取/需求点 API）。
- 新增切片：`features/requirement-{reader,point-workbench,point-detail,quality,case-generation,import,endpoint-review,scenario,case-picker,fixplan,summary,coverage-audit}`；`widgets/requirement-workspace`（文档列表/需求点表/覆盖头/搜索/思维导图/页面主体 + `api/{requirements,mindMap}`）；`pages/requirements/index.tsx` 只装配。
- `components/{AiSections,MindMap,ScrollTopFab}`、`utils/scroll` 按语义归位（实体 UI / 工作台 UI / shared）；需求域 127 处 `http.*` 全部收口到切片 `api/`，跨切片与跨层引用改走 `index.ts`。
- `pages/AiPanel.tsx`、`features/apitest/*`、`features/prototypes/*`、`components/AppLayout.tsx` 的旧需求引用改指实体/切片 public API；`App.tsx` 路由改指 `pages/requirements`。
- 验证：web tsc、前端门禁 92→60（prune 32 条）、code-health 通过（环 0）、未使用变量/重复审计 0 阻断、web build 20.5s。
- 未做：`RequirementsPage` 1954、`TestPointWorkbenchDrawer` 2038、`RequirementReader` 1559、`RequirementScenarioModal` 1186、`BatchCaseGenerationDrawer` 589、`CoverageAuditModal` 596 仍按存量基线保留（路径已改名），组件/页面二次拆分列为后续小批；本轮不改行为。

### 接口测试域后端（2026-12-01 批次 5a 完成）

- 新增 `server/src/modules/apitest/`：`index.ts`（router + Postman/OpenAPI 解析公共 API）、`routes.ts`/`routes/{definitions,guards}.ts`、`services/{cases,definitions,postman,send,caseWrite,generationTasks,postmanSandbox}.ts`、`repositories/{cases,definitions}.ts` + barrel。
- 原 `routes/apitest*.ts`、`services/apitest*.ts`、`services/apiCaseWrite.ts`、`services/apiCaseGenerationTasks.ts`、`services/postmanSandbox.ts`、`repositories/apitest.ts`、`repositories/apiDefinitions.ts` 共 12 个文件迁入；`server/src/index.ts` 改指模块 index。
- 旧路径保留 7 个过渡转发器（路由 2、服务 4、仓储 1），覆盖 MCP / AI 能力 / AI 工具 / 测试对解析函数的引用。
- 未做：`repositories/cases.ts` 中的 API 用例/定义 SQL 仍为批次 2 的混合过渡文件（`apiCaseWrite` 继续经它取数）；Mock / 开放 API / 性能仍留在全局，作为相邻批次。

### 接口测试域前端（2026-12-01 批次 5b 完成）

- 新增 `entities/api-test`（方法配色、`canWriteApiAssets`、folderTree、用例/定义/Mock/AI 生成/自动化桥接 API 共 43 个请求函数）。
- 新增切片：`features/api-test-{definition,generation,import,request}`、`features/automation-environment`（ApiTest 与 Projects 共用）；`widgets/api-test-workspace`；`pages/api-test/index.tsx` 只装配；`App.tsx` 路由改指 `pages/api-test`。
- 旧 `pages/ApiTest.tsx`、`features/apitest/*`、`components/{MockRuleDrawer,PostmanImportModal,EnvVarsDrawer,AutomationEnvironmentManager}.tsx` 全部删除；59 处 UI 层 `http.*` 收口到实体 API。
- 二次拆分：`DefinitionWorkbench` 的通用小工具/空错态拆到 `ui/workbenchShared.tsx`（1574→1518），响应体着色/行号渲染拆到 `widgets/.../lib/codeLines.tsx`（主文件 2224→2147）。
- 验证：web tsc、前端门禁 60→51（prune 9）、code-health 通过（环 0、超限 60）、未使用变量/重复审计 0 阻断、web build 19.9s；接口测试域 72 个测试通过。
- 未做：`ApiTestPage` 2147、`DefinitionWorkbench` 1518、`MockRuleDrawer` 501 仍按存量基线保留（路径已改名）；Mock/开放 API 后端与前端规则抽屉的最终归属留待相邻批次。

### 自动化域后端（2026-12-01 批次 6a 完成）

- 新增 `server/src/modules/automation/`：`index.ts`（router）、`routes.ts`、`services/{orchestrator,schedule,runLaunch,scenarioRunner}.ts`、`repositories/{scenarios,runs,schedules,launch}.ts` + barrel。
- 原 `routes/automation.ts`、`services/automation*.ts`、`services/scenarioRunner.ts`、`services/scenarioRunLaunch.ts`、`repositories/automation*.ts` 共 9 个文件迁入；`index.ts` 改指模块 index。
- 旧路径保留 9 个过渡转发器，覆盖 MCP / 开放 API / GitLab 回归 / 备份恢复 / AI 工具的引用；`automationShared.ts` 作为接口测试与 Mock 共用工具留在全局。
- 未做：`orchestrator.ts` 805 行 / `scenarioRunner.ts` 879 行仍按存量基线保留（路径已改名），后续按用例边界拆分。

### 自动化域前端（2026-12-01 批次 6b 完成）

- 新增 `entities/automation`（场景/运行/定时/环境/设置/登录态 33 个请求函数）；`features/automation-{scenario,run,schedule}`；`widgets/automation-workspace`；`pages/automation/index.tsx` 只装配；`App.tsx` 路由改指新页。
- 旧 `pages/Automation.tsx`、`components/automation/*`、`components/ScriptEditor.tsx`、`utils/textDiff.ts` 删除；通用编辑器与 diff 下沉 `shared/ui/script-editor.tsx`、`shared/lib/textDiff.ts`。
- 自动化 UI 层 33 处 `http.*`（页面 20 + 组件 13）收口到实体；Settings / case-editor / case-detail 的 9 处跨页自动化调用同步改指 `entities/automation`；接口测试实体中的环境 CRUD 合并到 `entities/automation`。
- 场景 source 模板/类型/steps 互转拆到 `widgets/.../lib/scenarioSource.ts`（页面 735→705）。
- 验证：web tsc、前端门禁 51→43（prune 8）、code-health 通过（环 0、超限 60）、未使用变量/重复审计 0 阻断；自动化域 46 个测试通过。
- 未做：`ApiFlowEditor` 756、`AutomationPage` 705 按存量基线保留（路径已改名）。

### 设置域后端（2026-12-01 批次 7a 完成）

- 新增 `server/src/modules/settings/`：`index.ts`（router）、`routes.ts`、`services/{settings,backupJson}.ts`、`repositories/{settings,backupJson}.ts` + barrel。
- 原 `routes/settings.ts`、`services/settings.ts`、`services/backupJson.ts`、`repositories/settings.ts`、`repositories/backupJson.ts` 迁入；`index.ts` 改指模块 index。
- 旧路径保留 5 个过渡转发器；`services/backup.ts`（全局审计 + SQLite 文件备份）与组织域保持独立，作为横切/独立切片。
- 未做：`settings.ts` 814 行 / `routes.ts` 305 行按存量基线保留（路径已改名）；JSON 恢复对 RAG/场景运行的派生状态修复仍在本模块编排，后续可抽恢复服务。

### 设置域前端（2026-12-01 批次 7b 完成）

- 新增 `entities/settings`（AI/集成/用户角色/备份/审计/密钥/模板/资料 37 个请求函数）；`features/{profile,feishu-bot,wecom-bot,settings-case-template,settings-openapi,settings-notifications}`；`widgets/settings-workspace`；`pages/settings/index.tsx` 只装配；`App.tsx` 路由改指新页。
- 旧 `pages/Settings.tsx`(1482)、`components/{ProfileModal,FeishuBotPanel,WeComBotPanel}.tsx` 删除；页面内三个独立区块（用例模板/开放 API 密钥/消息模板）拆为设置子切片，主页面 1482→1114。
- 设置域 45 处页面级 `http.*` + 机器人/资料 21 处全部收口到实体/切片 api；`features/notifications` 补 public index，消除同层深路径引用。
- 验证：web tsc、前端门禁 43→37（prune 6）、code-health 通过（环 0、超限 60）、未使用变量/重复审计 0 阻断；设置域 33 个测试通过。
- 未做：`SettingsPage` 1114、`FeishuBotPanel` 438 按存量基线保留（路径已改名）；组织页（`pages/Organizations.tsx`）属独立组织域，未纳入本批。

### AI 工作台后端边界（2026-12-01 批次 8a 完成）

- 新增 `server/src/modules/ai/`：`index.ts`（router + 能力上下文助手）、`routes.ts`/`routes/*`（9 个子路由）、`services/*`（9 个 AI 应用服务）、`repositories/*`（13 个 AI 仓储 + barrel）。
- 原 `routes/ai.ts`、`routes/ai/*`、`services/ai*.ts`（9）、`repositories/ai*.ts`（13）共 32 个文件迁入；`ai/` 目录（Agent/能力/RAG 引擎）按适配层保留为全局库，模块经其编排。
- 旧路径保留 23 个过渡转发器（路由 1、服务 9、仓储 13）；需求域 routes 的 `capabilityContext/sendCapabilityError` 改走 AI 模块 public API。
- 未做：`ai/` 引擎未下沉 repository 层（多处直接 db/asyncDb 做事务与设置读取）；`agent.ts`/`caseDesign.ts`/`client.ts`/`rag.ts`/`tools.ts`/`writeTools.ts`/`planTools.ts` 仍按存量超限基线保留。

### AI 工作台前端（2026-12-01 批次 8b 完成）

- 新增 `entities/ai`（工作会话/Skills/待办/向量任务/MCP 管理 25 个请求函数）；`features/ai` 重构为 `api/`、`lib/`、`model/`、`ui/` 四段并补齐 public API（外部深路径引用清零）；新增 `widgets/ai-workspace`（页面 + 页级 api + MCP 编辑弹窗拆分）与 `widgets/agent-dock`（悬浮 Agent 抽屉）。
- 旧 `pages/AiPanel.tsx`(1539)、`components/AgentDock.tsx` 删除；`pages/ai/index.tsx` 只装配；`App.tsx` 与 `AppLayout` 改指新 widget。
- AI 域 66 处 `http.*` 全部收口：页面 49 → 实体/页级 api，features 内部 12 → `features/ai/api`，AgentDock 3 → 实体/页级 api；`uploadChatImage` 从 lib 拆到 api。
- 验证：web tsc、前端门禁 37→28（prune 9）、code-health 通过（环 0、超限 59）、未使用变量/重复审计 0 阻断、web build 通过；AI 域 88 个测试通过。
- 未做：`AiPanelPage` 1546、`features/ai/model/chatUtils.ts` 573、`workbenchChat.ts` 478、`AgentDock` 590 按存量基线保留（路径已改名）；AI 引擎与模块的依赖仍为 adapter 直连，后续可按能力域继续下沉。





## 前端存量收敛（2026-12-02 批次 9：门禁基线 28 → 0）

### 9a 技术目录归位（forbidden-dir 清零）

- `components/AppLayout.tsx`(815) → `widgets/app-shell/ui/AppLayout.tsx`，新增 `widgets/app-shell/index.ts` 与 `api/notifications.ts`（7 个通知请求从页面收口）；`App.tsx` 改指 `./widgets/app-shell`。
- `components/CoverageGovernor.tsx` → `features/requirement-coverage-audit/ui/CoverageGovernor.tsx`，6 个覆盖治理请求进切片 `api/coverageGovernor.ts`；`Regression` 页改走切片 public API。
- `components/TrendAreaChart.tsx` → `shared/ui/trend-area-chart.tsx`，由 `shared/ui` barrel 显式导出；Projects/MyWorkspace/Performance 三个页面改指。
- `components/NewCaseModal.tsx`：全仓无调用方的死代码，直接删除。
- `utils/redirects.ts` → `shared/lib/redirects.ts`；Login 改指。
- `components/AgentDock.tsx` 已在前批迁到 `widgets/agent-dock`，本次清掉基线与超限表里的过期路径。

### 9b 页面数据访问收口（15 个页面）

新增/扩展实体与切片 API，页面不再直接 `http.*`：

| 域 | 落地 |
|---|---|
| 认证/会话 | `entities/session` 增加 `login` |
| 缺陷 | `entities/defect` 增加分享读取/校验、流转 meta、流转提交、项目概览、搜索 |
| MCP OAuth | `entities/ai` 增加客户端读取、批准/拒绝 |
| 工作台 | `features/workspace/api` 增加个人汇总与通知已读；补切片 `index.ts` |
| 执行/版本 | `entities/execution`（记录、轮次）、`entities/version`（版本/成员/用例范围/风险/复制对比）、`entities/project`（概览/成员/维度/模块/端） |
| 统计/报告 | `entities/stats`（版本统计、验收报告、计划报告）、`entities/report`（报告 CRUD/生成）、`entities/import`（导入状态） |
| 组织 | `entities/organization`（组织/角色/成员/项目归属） |
| 原型 | `entities/prototype`（导入/版本/同步/画板/绑定/走查/草稿）；`features/prototypes` 补 public index |
| 协作 | `entities/collaboration`（迭代/任务/发布门禁/需求点树） |
| GitLab 回归 | `entities/gitlab`（连接/仓库/规则/推送/候选/批次/同步/Webhook）；标签映射下沉 `entities/gitlab/config/labels.ts` |
| 性能 | `features/performance`（场景/运行/k6 状态 + 默认脚本 config） |

- 两处页面 `setInterval` 轮询统一改 `shared/lib/usePolling.ts`（Performance 2.5s、Regression 4s，停止条件原样保留）。
- `pages/VersionDetail` 的 `parseCaseTags` 下沉 `entities/case/lib/tags.ts`；`Reports`/`VersionDetail`/`Prototypes`/`Regression`/`Organizations`/`Projects` 的超限增长通过压缩导入、标签下沉抵消，58→59 个超限文件维持基线不增长（AppLayout 路径改名后仍按存量保留）。

### 验证与遗留

- `check:frontend-architecture`：基线内待迁移 **0**（原 28）；`check:code-health`：环 0、超限 59、service 导出 3，全部在基线内；`check:unused` 通过；web tsc、web build 通过。
- `check:duplication` 仍有 2 条阻断，位于并行会话未跟踪文件 `server/src/repositories/openapi.ts`（`db`、`Database` 未使用），不属本批改动，未触碰；待该会话收尾后复查。
- 未做：AppLayout 818 行、RequirementsPage/AiPanelPage/ApiTestPage 等超限文件仍在基线；页面/切片内的存量拆分留待步骤⑤。
## 过渡转发器清理（2026-12-02 步骤④，部分完成）与超限拆分起步

### ④ 已删除 21/77 个转发器

- **设置域 5 个**：`routes/settings`、`services/settings`、`services/backupJson`、`repositories/settings`、`repositories/backupJson`。`modules/settings/index.ts` 扩展为 public API（router、备份编解码/流式导出、KV 读取、用户列表）；7 个全局调用方与 4 个测试改指模块 index。
- **接口测试域 7 个**：`routes/apitest`、`routes/apitestDefinitions`、`services/apiCaseWrite`、`services/apiCaseGenerationTasks`、`services/apitest`、`services/postmanSandbox`、`repositories/apitest`。模块 index 补齐生成任务/写入/沙箱/仓储读取导出；`index.ts` 与 5 个测试改指。
- **自动化域 9 个**：`routes/automation`、`services/automation`、`services/automationSchedule`、`services/scenarioRunner`、`services/scenarioRunLaunch`、`repositories/automation*`（4 个）。模块 index 补齐调度/场景运行/环境/批次仓储导出；`openApi`、`gitlab`、`regression/automation`、`automationShared`、apitest/settings 模块与 4 个测试改指。
- **断环**：新增全局叶子 `repositories/settingsStore.ts`（settings KV）与 `repositories/automationEnvironments.ts`（环境快照），供跨模块/横切服务共用，避免 `modules index → routes → service → 全局服务 → modules index` 回边；`db/settingsCache.ts` 由并行会话维护缓存/持久化，KV 单键读写收敛到 `settingsStore`。
- 验证：`check:architecture` 基线 0；`check:code-health` 环 0、超限 58；定向测试通过（设置 26、接口测试 16、自动化 25、接口/路由 22）。

### ④ 剩余 56 个暂缓

- 剩余集中在 defects/cases/execution（9）、requirements（24）、ai（23）。这些转发器的调用方大量位于 `ai/**`、`mcpServer/**` 与 `repositories/**`，正是并行会话正在做 MySQL 异步化改造的文件。
- 当前 `tsc` 的 41 个错误全部来自并行会话未完成的文件：`ai/agent.ts`、`ai/tools.ts`（异步仓储未 await）、`mcpServer/tools/{write,writeProject,core,operations}.ts`（`AsyncQueryable` 与 `Database` 签名不一致）、`repositories/modules.ts`（`findModuleInProject` 重复导出）。不属本批改动；为避免覆盖其未提交改动，暂停这 56 个的删除，待其收尾后按同样配方继续（优先 requirements，再 defects/cases/execution，ai 最后）。

### ⑤ 前端超限拆分（起步）

- `features/ai/model/chatUtils.ts` 572→393：工具中文名映射拆到 `features/ai/config/toolLabels.ts`（93 项，从构建产物恢复保持文案一致），审批展示拆到 `features/ai/model/approvalUtils.ts`（风险等级/字段标签/状态文案）。超限文件 59→58。
- 验证：web tsc、web build、`check:frontend-architecture` 0、`check:code-health`、`check:unused` 通过。
- 未做：其余 58 个超限文件（页面 32、服务端 26）仍按基线保留，后续按域拆分。
## 步骤④续（2026-12-02 晚）：转发器 56 → 51

- 删除 4 个：`repositories/executionQuery`、`repositories/executionWrite`、`services/caseUpdate`、`repositories/caseUpdate`；另清理清单里已不存在的 `repositories/aiToolsPlan`。
- `modules/execution/index.ts` 扩展查询/写入仓储导出（含 `RecordFilter` 类型与单/复数统计函数）；`modules/cases/index.ts` 扩展 `updateCase`/`CaseUpdateError` 与更新仓储读取。
- 调用方改指：`ai/tools`、`ai/writeTools`、`services/agentExecution`、`services/aiPlan`、`repositories/mcpTools`、`repositories/stats`、`services/projects`、`services/stats`、mcpServer 两个工具文件、`modules/execution/services/recordWrite`、`modules/ai/repositories/aiToolsWrite`，以及 `caseUpdateService` 测试。
- 验证：server tsc 0 错误；`check:architecture` 0；`check:code-health` 环 0；定向测试 11 个通过（用例更新/执行查询/分层执行/轮次报告）。
- **剩余 51 个属结构性纠缠，不能靠改 import 删除**：
  - `repositories/execution.ts`：`services/rounds`/`roundWrite` 被 modules/execution 内部依赖，若把 rounds 改成模块 public API 会形成 index→routes→service→rounds→index 环；而 defects 模块的 regression 又依赖 rounds，移动 rounds 会新增 defects↔execution 环。
  - `repositories/defects` + `services/defectWorkflow/defectIdentity`：`services/defectImport` 被 modules/defects/services/query 引用；`services/rounds` 又引用 defectWorkflow。二者都需要先把 defectImport/rounds 下沉为模块内服务或共享叶子。
  - `repositories/cases`：419 行混合文件，前半是模块核心仓储转发、后半是 API 用例/定义/生成任务 SQL；需先把 API SQL 合并进 modules/apitest 仓储。
  - requirements（24）、ai（23）：模块 public API 目前只有 router，且 AI 适配层与模块服务互相引用，需要逐能力域扩展契约后再删。

## 步骤⑤续（2026-12-02 晚）：超限文件 59 → 51

- `features/feishu-bot`：`FeishuBotPanel` 436→397；状态/色条映射下沉 `config/labels.ts`，模拟结果卡拆 `ui/SimResult.tsx`。
- `features/api-test-definition`：`MockRuleDrawer` 500→367；选项下沉 `config/mockOptions.ts`，场景弹窗与规则编辑器拆 `ui/MockRuleEditors.tsx`（仅展示与表单绑定）。
- `features/requirement-coverage-audit`：`CoverageAuditModal` 599→331；摘要/缺口/未落用例/明细折叠拆 `ui/CoverageAuditSections.tsx`，动作仍由父组件注入。
- `pages/Stats` 307→294：展示常量与覆盖率兜底下沉 `entities/stats/config/labels.ts`。
- `pages/MyWorkspace` 367→289：待办缺陷与协作动态拆 `features/workspace/ui/WorkspacePanels.tsx`（纯展示）。
- 验证：web tsc/build 通过、frontend-arch 0、code-health 通过（超限 51）、unused/duplication 无阻断。

### 当前总账

- 前端分层基线：0。
- 过渡转发器：77 → 51。
- 超限文件：59 → 51（前端从 32 降到 24）。
- 服务端 tsc：0；架构/健康/未使用/重复审计全部通过。
- 仍未 commit / push / 发布 / 重启生产。
- 全量测试（14:19 收尾）：**891 tests / 885 pass / 2 fail / 4 skip**。两个失败均为时间敏感/负载超时，非本轮改动：
  - `串行队列：同一时刻只执行一个任务`：既有时间敏感用例（批次 1 已记录，单跑通过）；
  - `xmindImport.test.ts`：全量中单文件耗时 295s 触发文件级超时，单跑 5/5 通过（本机负载高，单文件耗时 123s）。
## 步骤⑤续（2026-12-02 夜）：原型查看器拆分、超限 51 → 50

- `features/prototypes/PrototypeViewer` 589→387：
  - 侧栏（原型选择/画板检索/章节绑定）拆 `ui/PrototypeSidebar.tsx`（264 行，纯展示，~30 个注入 props）；
  - 画布（缩放工具栏/拖拽平移/图片加载）拆 `ui/PrototypeCanvas.tsx`；
  - 图片地址 helper 下沉 `lib/boardImage.ts`；来源文案下沉 `config/labels.ts`；
  - `PrototypeBoard`/`PrototypeViewerProps` 移入切片 `types.ts`——type-only 循环也会被 code-health 计入，必须用共享类型文件断开 `Viewer ↔ Sidebar/boardImage` 的环。
- 两个临界文件清零：`automation-schedule/ui/ScheduleDrawer` 401→400、`defect-create/ui/DefectCreateWorkspace` 402→400（合并同模块导入）。
- 验证：web tsc/build 通过、frontend-arch 0、code-health 环 0/超限 50、unused 无阻断。
- 当前总账：转发器 51、超限 50（前端 23、服务端 27）、前端分层基线 0。
## 步骤⑤续（2026-12-02 深夜）：组织页拆出切片，超限 50 → 49

- 新增 `features/organization-management` 切片：`model/types.ts`（OrgRow/OrgMember/AssignableUser/OrgRole）、`ui/OrganizationDialogs.tsx`（组织详情抽屉 + 成员角色弹窗）、`index.ts` public API。
- `pages/Organizations` 414→295：抽屉与成员弹窗整块迁出，页面只保留列表、编辑组织/移入项目两个轻量弹窗与请求编排。
- 验证：web tsc/build 通过、frontend-arch 0、code-health 环 0/超限 49、unused/duplication 无阻断。
- 当前总账：转发器 51、超限 49（前端 22、服务端 27）、前端分层基线 0。
## 步骤⑤续（2026-12-03）：自动化工作台拆分，超限 49 → 48

- `widgets/automation-workspace/ui/AutomationPage` 705→594：
  - 版本历史/关联用例/运行记录三个页签拆 `ui/ScenarioDetailTabs.tsx`（176 行，`ScenarioVersionsTab`/`ScenarioCasesTab`/`ScenarioRunsTab`）；
  - 新建场景的三种格式入口卡拆 `ui/CreateFormatCards.tsx`；
  - 页面只保留场景列表、编辑器、保存/运行编排与弹窗状态；`entities/automation` 导入压缩为单行抵消剩余行数。
- 验证：web tsc/build 通过、frontend-arch 0、code-health 环 0/超限 48、unused/duplication 无阻断。
- 当前总账：转发器 51、超限 48（前端 21、服务端 27）、前端分层基线 0。
## 步骤⑤续（2026-12-03）：版本页拆入实体，超限 48 → 47

- `pages/Versions` 523→294，版本卡片视图与编辑/失败弹窗下沉 `entities/version`：
  - `model/types.ts`：`VersionView`；
  - `lib/buildVersionView.ts`：原始行 → 窗口/进度/状态视图（dayjs 计算）；
  - `ui/VersionCard.tsx`：卡片主体 + 生命周期菜单（134 行）；
  - `ui/VersionEditorModal.tsx`：新建/编辑表单弹窗；
  - `ui/VersionFailedDrawer.tsx`：失败用例抽屉。
- 页面只保留列表筛选、指标、保存/删除/发布/复制等编排与三个动作入口；实体 `index.ts` 补齐 public API。
- 验证：web tsc/build 通过、frontend-arch 0、code-health 环 0/超限 47、unused/duplication 无阻断。
- 当前总账：转发器 51、超限 47（前端 20、服务端 27）、前端分层基线 0。
## 步骤⑤续（2026-12-03）：性能页拆入特性域，超限 47 → 46

- `pages/Performance` 628→294，整体下沉 `features/performance`：
  - `model/types.ts`：Scenario/RunRow/StageRow/ThresholdRow；
  - `lib/metrics.ts`：k6 指标/阈值配置、耗时/指标换算、图表点位构建；
  - `lib/columns.tsx`：场景/运行记录表格列（动作注入）；
  - `ui/RunDetailDrawer.tsx`：运行详情（指标卡/环比/阈值/趋势）；
  - `ui/ScenarioEditorDrawer.tsx`：场景编辑（压力、分段、阈值、脚本）；
  - `ui/PerformanceBoards.tsx`：k6 未安装引导 + 场景/运行两表。
- 页面只保留筛选/加载/运行/保存等编排，经 `features/performance` public API 导入子组件（跨切片深路径会被门禁拦）。
- 验证：web tsc/build 通过、frontend-arch 0、code-health 环 0/超限 46、unused/duplication 无阻断。
- 当前总账：转发器 51、超限 46（前端 19、服务端 27）、前端分层基线 0。
## 步骤⑤续（2026-12-03）：通知中心抽为独立 widget，超限 46 → 45

- 新增 `widgets/notification-center`（public index + `ui/NotificationCenter.tsx` + `api/notifications.ts`）：
  - 铃铛角标、通知抽屉（分类/搜索/分页/按天分组）、已读/未读/删除/清空、水位线轮询、右下角 toast、通知偏好与详情弹窗全部自包含；
  - API 从 `widgets/app-shell/api` 迁入通知切片自己的 `api/`，避免同名切片深层依赖与环。
- `widgets/app-shell/ui/AppLayout` **817→311**：只保留项目/组织切换、导航菜单、账户菜单、Profile/AI 抽屉与 `<NotificationCenter />`；通知相关状态/副作用/处理函数/抽屉/弹窗全部移除。
- 切分过程中修复了自动提取把轮询 `useEffect` 的 `return () =>` 误判为组件 `return (` 的接缝问题，并将侧栏菜单代码从通知组件移回壳层。
- 验证：web tsc/build 通过、frontend-arch 0（index 禁 default 转发，改具名导出）、code-health 环 0/超限 45、unused 通过。`check:duplication` 仅剩并行会话在改的 `server/src/services/prototypes.ts` 未使用 `db` 导入（非本轮改动，未触碰）；server tsc 0。
- 当前总账：转发器 51、超限 45（前端 18、服务端 27）、前端分层基线 0。
## 步骤⑤续（2026-12-03）：批量生成抽屉拆分，超限 45 → 44

- `features/requirement-case-generation/ui/BatchCaseGenerationDrawer` **589→397**：
  - `model/types.ts`：抽屉入参与 `SettledOutcome`；
  - `ui/BatchGenerationControls.tsx`（101）：范围提示、风格/模板/条数预算、开始生成；
  - `ui/BatchGenerationStatus.tsx`（123）：进度、失败批、兜底点、测试点覆盖与结果提示；
  - `ui/BatchGenerationContent.tsx`（168）：控制区 + 状态区 + 复核列表 + 预检弹窗的组合，页面用 `contentModel` 一次性注入。
  - 页面只保留生成任务状态机（轮询/恢复/取消/导入/补生成）与 Drawer 壳。
- 验证：web tsc/build 通过、frontend-arch 0、code-health 环 0/超限 44、unused 通过；duplication 仍只剩并行会话 `server/src/services/prototypes.ts` 的未使用 `db`（非本批）。
- 当前总账：转发器 51、超限 44（前端 17、服务端 27）、前端分层基线 0。
## 步骤④续（2026-12-03）：缺陷导入下沉，转发器 51 → 49

- `services/defectImport.ts`（1085 行）迁入 `modules/defects/services/defectImport.ts`：
  - 仅调整相对路径；缺陷仓储改用模块内 `../repositories/index.js`，编号工具改用 `../domain/fields.js`；
  - 调用方：`modules/defects/services/query`、`routes/import`、`services/importReport`、`services/importRoutes`、`defectImport` 测试统一改指模块 public API。
- `modules/defects/index.ts` 扩展 public API：导入管线（模板/解析/映射/提交/撤销/导出/上下文）与仓储读取（缺陷/模板/关注者/关联存在性/列表 where/模块），含 `DefectListFilters`、`DefectCommitOutcome` 类型。
- 删除转发器 `repositories/defects.ts`、`services/defectIdentity.ts`；ai/mcpServer/reportDocx/aiToolsQuery 等 6 处调用方改指模块 index。
- 验证：server tsc 0、`check:architecture` 0、缺陷导入/流程测试 16 通过；超限基线按路径改名（`modules/defects/services/defectImport.ts` 1086 行，阈值 600）。
- **门禁外部阻塞**：`check:code-health` 报新环 `modules/requirements/index → routes/documents → services/prototypes/mixedDocs → 要求模块 index`，来自并行会话 17:19 的 `mixedDocs` 改动（非本批文件，未触碰）；`check:duplication` 仍只剩并行会话 `services/prototypes.ts` 未使用 `db`。
- 当前总账：转发器 49、超限 44（前端 17、服务端 27）。
## 步骤④续（2026-12-03）：混合用例仓储收敛，转发器 49 → 48

- 删除 `repositories/cases.ts`（419 行混合文件：核心仓储转发 + API 用例/定义/生成任务 SQL）。
- API SQL 并入接口测试模块：
  - `modules/apitest/repositories/cases.ts` 515 行：API 用例/定义增删改查、文件夹、名称查重、Postman 导入写入、`API_CASE_SELECT/API_DEFINITION_SELECT`；
  - `modules/apitest/repositories/generationTasks.ts` 190 行：生成任务与会话契约的行类型与同步查询；
  - apitest 内部服务改指本地仓储；外部 mcp/ai 的 API 读取改指 `modules/apitest/index`。
- 核心仓储调用改指用例模块 public API：
  - 8 个 `modules/cases/services/*` 改指模块内 `../repositories/index.js`；
  - ai（businessTools/caseInsight/rag/tools/writeTools）、mcpServer/core、`services/importRoutes`、`repositories/executionAccess` 改指 `modules/cases/index`；
  - cases index 扩展核心仓储读取导出；`listCaseTags` 与查询服务同名，仓储版以 `listCaseTagRows` 别名导出。
- 验证：server tsc 除并行会话在改的 `caseImportAi` 外为 0；`check:architecture` 0；`check:code-health` 环 0/超限 44；duplication 只剩并行会话 `services/caseImportAi.ts` 的未使用导入（非本批，未触碰）；转发器 48。
- 状态：`caseImportAi` 并行编辑中，定向测试暂被其未完成导出阻塞，待其收尾后复跑。
- 补充（18:15）：并行 `caseImportAi` 收尾后 server tsc 0；`apiCaseWrite/apiDefinitionSync/caseUpdateService` 22 个测试通过。`check:duplication` 仍剩 2 条并行会话未使用导入（`mcpServer/tools/write.ts` 的 `requireSyncDatabase`、`services/caseImportAi.ts` 的 `asyncDb`），非本批。
## 步骤④续（2026-12-03）：执行核心转发器删除，转发器 48 → 47

- 新增全局叶子 `repositories/executionRoundCore.ts`：`RoundRow`、`findRoundById`、`summarizeRound`（从 modules/execution/repositories/core.ts 下沉，模块再导出保持契约）。
- 轮次服务 `services/rounds.ts`、`roundWrite.ts` 改指叶子，解开「execution index → routes → services/core → 全局 rounds → execution index」的环；execution 模块 index 新增核心读取导出。
- mcpServer domain/operations/write、`services/agentExecution`、`layeredRoundsReports` 测试改指 `modules/execution/index`；删除 `repositories/execution.ts` 与转发器条目。
- 顺带清理并行遗留的 2 条未使用导入（`mcpServer/tools/write` 的 `requireSyncDatabase`、`services/caseImportAi` 的 `asyncDb`），`check:duplication` 恢复 0 阻断。
- 验证：非并行文件 server tsc 0；`check:architecture` 0；`check:code-health` 环 0/超限 44；轮次/执行核心测试 14 通过。
- 外部状态：并行会话正在把 requirements/documents 改 async（18:20 仍在写），当前 tsc 错误全部来自该文件，非本批；待其收尾后复跑全量。
- 当前总账：转发器 47、超限 44（前端 17、服务端 27）。
- 补充（18:26）：并行 requirements/documents async 改造收尾后 server tsc 恢复 0；当前四门禁（architecture/code-health/duplication/unused）全部通过，转发器 47。
## 步骤④续（2026-12-03）：defectWorkflow 转发器转共享内核，转发器 47 → 46

- 缺陷状态常量（`DEFECT_STATUS_FLOW`/`FAST_CLOSE_*`/`RESOLUTION_TYPES`/`OPEN_DEFECT_STATUSES`）下沉到顶层共享内核 `server/src/defectStatuses.ts`：
  - `modules/defects/domain/workflow.ts` 只保留规则函数，从顶层内核导入并再导出常量（domain 层禁止 import services）；
  - `services/defectWorkflow.ts` 变为稳定导出入口（`export { ... } from '../defectStatuses.js'`），rounds/协作/版本/工作台等存量调用方零改动；
  - 共享常量仍只有一份字面量，重复基线按路径改名（module workflow → defectStatuses）。
- 删除 `services/defectWorkflow.ts` 的 TRANSITIONAL_FORWARDERS 条目（文件保留为稳定入口）。
- 验证：server tsc 0、`check:architecture` 0、`check:code-health` 环 0/超限 44、duplication/unused 0；缺陷流程/导入/轮次测试 18 通过。
- 当前总账：转发器 46、超限 44（前端 17、服务端 27）。
## 步骤④续（2026-12-03）：需求模块公开面收口，转发器 46 → 27

- `modules/requirements/index.ts` 扩为需求域唯一公开面：AI 能力、报告、MCP、原型服务需要的仓储/服务函数全部显式具名导出（禁止 `export *`），调用方统一改指模块 index。
- `services/prototypes/mixedDocs.ts`（335 行）迁入 `modules/requirements/services/mixedDocs.ts`：它只服务需求文档混装清理，原位置反向依赖需求转发器并阻塞收口；迁移后改为模块内相对导入，需求路由改本地引用。
- 新增 `ai/capabilityHttp.ts`：`capabilityContext`/`sendCapabilityError` 从 AI 模块路由下沉为 AI 适配层 HTTP 入口，需求路由不再 import `modules/ai/index`，解开「requirements index → routes → modules/ai index → aiDesign → requirements index」的环；`modules/ai/routes/capabilities` 保留同名再导出。
- 删除 19 个纯转发器（评论/点查询/点仓储/提取范围/模块归属调用点/点分析/点润色/场景/写入/audit/删除/纠偏/导入/大纲/端点/质量修复/原文回构/章节/点关联用例），保留 5 个：`repositories/requirements`、`services/requirementModules` 因被需求路由反向依赖；`requirementPointMatch`、`requirements/protoPoints` 被已发布迁移 081/096 引用（迁移禁止编辑）；`requirements/structure` 被抽取任务反向依赖。
- 验证：server tsc 0、build 0；`check:architecture` 0；`check:code-health` 环 0/超限 44；需求域 110 个测试通过；`check:duplication` 仅剩并行会话 async 改造的 5 条未使用导入（非本批，未触碰）。
- 当前总账：转发器 27、超限 44（前端 17、服务端 27）。
## 步骤⑤续（2026-12-03）：前端大件拆分，超限 44 → 42

- `features/ai/model/workbenchChat.ts`（477）拆出三个纯模块：`textReveal.ts`（打字机增量状态机，工厂注入 onDelta）、`workbenchChatTypes.ts`（快照/宿主契约）、`messageMapping.ts`（服务端消息行→ChatMsg）；`closePendingApprovals` 纯函数移入 `approvalUtils.ts`。主文件 394 行，行为与导出契约不变（原路径继续 re-export 类型与映射）。
- `features/automation-scenario/ui/ApiFlowEditor.tsx`（755）拆出 `lib/apiFlowModel.ts`（步骤类型/常量/默认节点/source JSON 解析序列化）与 `ui/ApiFlowStepDetail.tsx`（启停开关、控制器详情）、`ui/ApiFlowDefinitionModal.tsx`（定义库插入弹窗）；主文件 394 行。
- 验证：web tsc 0、web build 通过、`check:frontend-architecture` 0、`check:code-health` 环 0/超限 42、duplication 0；`check:unused-vars` 通过。
- 当前总账：转发器 27、超限 42（前端 15、服务端 27）。
## 步骤⑤续（2026-12-03）：页面装配化，超限 44 → 39

- `pages/Prototypes.tsx`（716）整体下沉为 `widgets/prototype-library`：导入弹窗拆为 `PrototypeImportModal.tsx`（表单类型/来源切换/文件选择），工作区保留列表、版本、重命名、适用端与查看器；页面只做路由装配。
- `pages/Reports.tsx`（721）整体下沉为 `widgets/report-workspace`：生成/新建弹窗拆为 `ReportFormModals.tsx`，报告列表拆为 `ReportListTable.tsx`，工作区保留阅读器、导出与数据编排；页面保留 `actionRequest` 透传。
- `pages/Collaboration.tsx`（671）整体下沉为 `widgets/collaboration-workspace`：编辑弹窗与发布门禁弹窗拆为 `CollaborationModals.tsx`；工作区保留看板/任务/发布三个页签与数据编排。
- 验证：web tsc 0、web build 通过、`check:frontend-architecture` 0、`check:code-health` 环 0/超限 39、duplication/unused 0。
- 当前总账：转发器 26、超限 39（前端 12、服务端 27）。
## 步骤④续（2026-12-03）：版本风险仓储拆分，超限 39 → 38

- `repositories/versions.ts`（663）把风险登记读写拆到 `repositories/versionRisks.ts`（`VersionRiskRow/Input/Patch` + list/find/insert/update/delete），主仓储降至 575 行。
- `services/versions.ts`、`services/aiPlan.ts`、`services/planDocx.ts` 改指新仓储；行为与 SQL 原样搬移。
- 验证：并行 `pointQueries` async 改造收尾后 server tsc 0；`check:code-health` 环 0/超限 38；`planDocx/versionAcceptance` 8 个测试通过；四门禁全绿。
- 当前总账：转发器 26、超限 38（前端 12、服务端 26）。
## 步骤⑤续（2026-12-03）：项目页装配化 + 原型/设置服务拆分，超限 38 → 35

- `pages/Projects.tsx`（772）整体下沉为 `widgets/project-workspace`：约 250 行概览面板拆为 `ProjectOverviewPanel.tsx`，工作区保留项目列表、成员/模块管理与编辑抽屉；页面只做装配。
- `services/prototypes/index.ts`（659）把图片处理（缩略图/宽高/画布名）拆到 `prototypes/images.ts`，路径与文件响应（TMP_DIR/ensureDirs/newStoragePath/resolveBoardFile/contentTypeOf）拆到 `prototypes/paths.ts`，主文件降至 598。
- `modules/settings/routes.ts`（305）把 `requireProjectMemberManagement`/`bodyOf` 抽到 `modules/settings/helpers.ts`，路由降至 290。
- 验证：web tsc/build 通过；`check:code-health` 环 0/超限 35；duplication/unused 0；server tsc 暂被并行 `extractionTasks` async 改造阻塞（76 条均在其调用链），本批文件无错误。
- 当前总账：转发器 26、超限 35（前端 11、服务端 24）。
## 步骤④续（2026-12-03）：AI 计划工具 / MCP 写工具拆分，超限 35 → 33

- `ai/planTools.ts`（629）把项目成员/角色三个管理员工具拆到 `ai/planMemberTools.ts`，共用 `projectId/fail` 下沉 `ai/toolHelpers.ts`；主文件 537。
- `mcpServer/tools/write.ts`（765）把 8 个接口用例/定义写工具拆到 `mcpServer/tools/writeApi.ts`，共用审计下沉 `auditWrite.ts`；主文件 556。
- 验证：本批文件 tsc 0（全局剩并行 `defects` async 改造错误）；`check:code-health` 环 0/超限 33；duplication 仅剩并行 `defectImport` 未使用导入。
- 当前总账：转发器 26、超限 33（前端 11、服务端 22）。
## 步骤④续（2026-12-03）：Agent 主循环拆分，超限 33 → 32

- `ai/agent.ts`（725）拆出 `ai/agentMessages.ts`（上下文窗口、孤儿 tool_use 修复、工具参数解析，95 行）与 `ai/agentPrompt.ts`（系统提示词、环境事实、涉及端缓存，73 行）；主循环降至 573。
- `ai/planTools.ts`（629）→ 537：成员/角色工具与共用 helper 独立；`mcpServer/tools/write.ts`（765）→ 556：接口写工具与审计独立，并修复 `writeApi` 模块副作用导致的 MCP 工具重复注册。
- 验证：目标测试 22 条通过（agent 四套）；`check:code-health` 环 0/超限 32；duplication/unused 0；server tsc 0。
- 当前总账：转发器 26、超限 32（前端 11、服务端 21）。
## 步骤④续（2026-12-03）：项目仓储拆分，超限 32 → 31

- `repositories/projects.ts`（803）拆出 `projectMembers.ts`（成员/项目角色，60 行）、`projectEndpoints.ts`（适用端/业务域/轮次端范围，145 行）、`projectCrud.ts`（项目基础读写，65 行）；主仓储降至 577。
- 原路径保留显式再导出，`services/projects.ts`、AI 工具等调用方零改动；删除 SQL 常量统一在 `projectMembers` 导出，避免重复 SQL。
- 验证：server tsc 0；`check:code-health` 环 0/超限 31；duplication/unused 0；项目定向测试 4 通过。
- 当前总账：转发器 26、超限 31（前端 11、服务端 20）。
## 步骤④续（2026-12-03）：覆盖对账服务拆分，超限 31 → 30

- `services/coverageReconciliation.ts`（744）拆出 `coverageSegments.ts`（原文分段/清洗/片段哈希，126 行）与 `coverageAiParse.ts`（AI 映射解析，57 行）；主服务降至 572。
- 原路径继续导出分段函数，`services/coverage.ts` 与测试零改动；算法版本/缓存口径不变。
- 验证：server tsc 0；覆盖对账 8 测试通过；`check:code-health` 环 0/超限 30；duplication/unused 0。
- 当前总账：转发器 26、超限 30（前端 11、服务端 19）。
## 步骤④续（2026-12-03）：回归仓储拆分，超限 30 → 29

- `repositories/regression.ts`（829）拆出 `regressionBaseline.ts`（项目回归设置/核心基线，105 行）与 `regressionDefects.ts`（缺陷回归验证，129 行），SQL 拼装 helper 下沉 `regressionShared.ts`；主仓储 591。
- 原路径保留显式再导出，回归服务/AI/批次调用方零改动。
- 验证：server tsc 0；回归/批次 18 个测试通过；`check:code-health` 环 0/超限 29；duplication/unused 0。
- 当前总账：转发器 26、超限 29（前端 11、服务端 18）。
## 步骤④续（2026-12-03）：GitLab 同步服务拆分，超限 29 → 28

- `services/gitlab/sync.ts`（870）拆出 `syncSettings.ts`（同步设置/项目回归开关/保留期清理，151 行）与 `syncModel.ts`（日期、分支、推送/提交/diff 规范化，139 行）；主同步流程 599。
- 原路径继续导出设置类型与 `parseBranchPatterns` 等外部契约，webhook/路由零改动。
- 验证：server tsc 0；GitLab 同步/分层测试 12 通过；`check:code-health` 环 0/超限 28；duplication/unused 0。
- 当前总账：转发器 26、超限 28（前端 11、服务端 17）。
## 步骤④续（2026-12-03）：设置账号用例拆分，超限 28 → 27

- `modules/settings/services/settings.ts`（814）把个人资料/密码、用户、角色、项目成员用例拆到 `settingsAccounts.ts`（282 行），共用错误出口与 actor 类型下沉 `settingsShared.ts`；主设置服务 531。
- 原服务路径继续再导出账号函数，`settings/routes.ts` 与前端接口零改动；设置服务导出超限从 3 个降到 2 个。
- 验证：server tsc 0；`check:code-health` 环 0/超限 27、service 导出 2；duplication/unused 0。
- 当前总账：转发器 26、超限 27（前端 11、服务端 16）。
## 步骤④续（2026-12-03）：自动化编排拆分，超限 27 → 26

- `modules/automation/services/orchestrator.ts`（805）把定时任务用例拆到 `orchestratorSchedules.ts`（218 行），权限/错误/审计名称出口下沉 `orchestratorShared.ts`；主文件 577。
- 原服务路径继续再导出计划函数，路由/前端零改动；自动化 service 单文件导出超限从 2 个降到 1 个。
- 验证：server tsc 0；自动化计划/场景源码/运行项测试 29 条通过；`check:code-health` 环 0/超限 26、service 导出 1；duplication/unused 0。
- 当前总账：转发器 26、超限 26（前端 11、服务端 15）。
## 步骤④续（2026-12-04）：AI 写工具拆分，超限 26 → 25

- `ai/writeTools.ts`（941）把缺陷写工具（创建/更新/评论/关注/合并/批量流转）拆到 `writeDefectTools.ts`（317 行），执行记录写工具拆到 `writeExecutionTools.ts`（71 行）；主写工具 598。
- `PRIORITIES` 下沉 `toolHelpers.ts`，`projectId/fail` 复用共享 helper；工具注册顺序与名称不变。
- 验证：server tsc 0；Agent 工具注册/审批 8 条通过；`check:code-health` 环 0/超限 25、service 导出 1；duplication/unused 0。
- 当前总账：转发器 26、超限 25（前端 11、服务端 14）。
## 步骤④续（2026-12-04）：纠偏计划校验/应用拆分，超限 25 → 24

- `modules/requirements/services/fixplan.ts`（806）把校验、漂移守卫、合并引用随迁与事务应用拆到 `fixplanApply.ts`（374 行）；主构建/缓存服务降至 454。
- 计划类型（FixOp/ExistingPoint/FixPlan 等）随应用块统一导出，主服务与模块 public API 继续再导出，调用方零改动。
- 验证：server tsc 0；纠偏/结构/审查测试 32 条通过；`check:code-health` 环 0/超限 24、service 导出 1；duplication/unused 0。
- 当前总账：转发器 26、超限 24（前端 11、服务端 13）。
## 步骤④续（2026-12-04）：场景执行器拆分，超限 24 → 23

- `modules/automation/services/scenarioRunner.ts`（879）拆出 `scenarioSource.ts`（223 行：steps/script/api 源码归一与 checksum）与 `scenarioRuntime.ts`（运行时失败类型、看门狗、登录态、截图、浏览器会话）；主执行循环 596。
- 原服务路径继续再导出源码归一函数与类型，编排/路由/测试零改动。
- 验证：server tsc 0；场景源码/自动化计划/运行项 29 条通过；`check:code-health` 环 0/超限 23、service 导出 1；duplication/unused 0。
- 当前总账：转发器 26、超限 23（前端 11、服务端 12）。
## 步骤④续（2026-12-04）：用例导入拆分，超限 23 → 22

- `services/caseImport.ts`（1203）拆出 `caseImportParsing.ts`（586 行：字段别名/列匹配/单元格清洗/文件解析）与 `caseImportModules.ts`（154 行：模块解析、项目上下文预载、需求点匹配）；主管线/提交撤销 506。
- 主服务 `export *` 解析层并显式再导出上下文函数，MCP/AI/导入路由等调用方零改动。
- 验证：server tsc 0；用例导入/管线/相似度 39 条通过；`check:code-health` 环 0/超限 22、service 导出 1；duplication/unused 0。
- 当前总账：转发器 26、超限 22（前端 11、服务端 11）。
## 步骤④续（2026-12-04）：缺陷导入拆分，超限 22 → 21

- `modules/defects/services/defectImport.ts`（1083）拆出 `defectImportParsing.ts`（332 行：缺陷词表/列匹配/文件解析）与 `defectImportExport.ts`（193 行：禅道兼容导出列/导入模板）；主管线/提交撤销 582。
- 原服务 `export *` 解析层并显式再导出导出函数，路由/导入报告/撤销调用方零改动。
- 验证：server tsc 0；缺陷导入/导出 6 条通过；`check:code-health` 环 0/超限 21、service 导出 1；duplication/unused 0。
- 当前总账：转发器 26、超限 21（前端 11、服务端 10）。
## 步骤④续（2026-12-04）：GitLab 应用服务拆分，超限 21 → 20

- `services/gitlab.ts`（1020）拆出 `gitlabShared.ts`（鉴权/错误/行映射，90 行）、`gitlabConnections.ts`（连接与仓库管理，323 行）、`gitlabSettings.ts`（需求点路径/核心回归/同步设置/概览，231 行）；主服务保留推送评审、规则与批次，降至 400。
- 原服务 `export *` 两个子服务并导入共享 helper，调用方零改动；service 单文件导出超限从 1 个降到 **0**。
- 验证：server tsc 0；GitLab 同步/分层 12 条通过；`check:code-health` 环 0/超限 20、service 导出 0；duplication/unused 0。
- 当前总账：转发器 26、超限 20（前端 11、服务端 9）。
## 步骤④续（2026-12-04）：GitLab 仓储拆分，超限 20 → 19

- `repositories/gitlab.ts`（1332）拆出 `gitlabTypes.ts`（220 行，行类型与列表 SELECT）、`gitlabCore.ts`（425 行，连接/仓库/推送/候选）、`gitlabRules.ts`（163 行，匹配规则/回归批次）；主仓储 539。
- 原路径 `export *` 三个子模块，所有 `gitlabRepo.*` 调用方零改动；仓储重复 SQL 仍为 0。
- 验证：server tsc 0；GitLab 同步/分层 12 条通过；`check:code-health` 环 0/超限 19、service 导出 0；duplication/unused 0。
- 当前总账：转发器 26、超限 19（前端 11、服务端 8）。
## 步骤④续（2026-12-04）：原型仓储拆分，超限 19 → 18

- `repositories/prototypes.ts`（1260）拆出 `prototypesTypes.ts`（类型/列表 SELECT，178 行）、`prototypesCore.ts`（原型/画板/需求点核心读写，267 行）、`prototypesLinks.ts`（章节绑定/走查，234 行）、`prototypesWrite.ts`（导入落库/版本同步/自动同步，588 行）；主仓储变为统一再导出。
- `countAnnotationsForSections` 改为复用核心 `countAnnotations`，消除重复 SQL；原路径 `export *` 四个子模块，调用方零改动。
- 验证：server tsc 0；原型相关 21 条通过；`check:code-health` 环 0/超限 18、service 导出 0；duplication/unused 0。
- 当前总账：转发器 26、超限 18（前端 11、服务端 7）。
## 步骤④续（2026-12-04）：抽取任务服务拆分，超限 18 → 17

- `services/extractionTasks.ts`（966）拆出 `extractionTaskRuntime.ts`（142 行：取消句柄、心跳、终态、完成通知、幂等键回查、任务读取）与 `extractionScenarioTasks.ts`（312 行：场景 E2E 批量生成、业务场景提取）；主服务 535。
- 原路径继续再导出场景任务与 `getExtractionTask`，路由/能力调用方零改动。
- 验证：server tsc 0；场景提取/批次断点 5 条通过；`check:code-health` 环 0/超限 17、service 导出 0；duplication/unused 0。
- 当前总账：转发器 26、超限 17（前端 11、服务端 6）。
## 步骤④续（2026-12-04）：验收报告文档拆分，超限 17 → 16

- `services/reportDocx.ts`（1168）拆出 `reportDocxStyle.ts`（版式常量，41 行）、`reportDocxData.ts`（取数，167 行）、`reportDocxHelpers.ts`（docx 排版 helper，188 行）、`reportDocxFront.ts`（封面/文档控制/摘要/总览，217 行）；主文档执行/缺陷/风险/结论/附录/装配 567。
- 原文件继续导出 `gatherReportData`/`ReportDocxData`，AI 报告叙事与报告路由零改动。
- 验证：server tsc 0；报告/计划 Word 2 条通过；`check:code-health` 环 0/超限 16、service 导出 0；duplication/unused 0。
- 当前总账：转发器 26、超限 16（前端 11、服务端 5）。
## 步骤④续（2026-12-04）：AI 内置工具拆分，超限 16 → 15

- `ai/tools.ts`（1431）拆出 `queryToolsCore.ts`（591 行，用例/执行/版本/缺陷/报告/需求点核心查询）、`queryToolsExtended.ts`（559 行，重复检查/迭代/通知/接口测试/自动化/证据回读）、`shellTools.ts`（258 行，本地命令与脚本执行）、`toolModuleResolve.ts`（模块名→模块 ID，55 行）。
- 主文件只保留 Schema 校验、注册表与查找（120 行）；注册顺序与工具名完全不变，`runBackgroundCommand`/`getShellTools` 等公开导出经主文件再导出，调用方零改动。
- 验证：server tsc 0；agentToolRegistry/agentApprovals 8 条通过；`check:code-health` 环 0/超限 15、service 导出 0；duplication/unused 0；`npm run verify` exit 0（893 tests / 889 pass / 0 fail）。
- 当前总账：转发器 26、超限 15（前端 11、服务端 4）。
## 步骤④续（2026-12-04）：原型应用服务拆分，超限 15 → 14

- `services/prototypes.ts`（1365）拆为 `services/prototypes/{shared,registry,vision,draftPlan,draftConfirm,walk,links}.ts`：共享类型与错误 helper 142 行、导入/版本/画板 386、视觉测试点 186、草稿预检/计划 271、草稿落库 529、走查 177、绑定 166。
- 原路径只保留 public API 再导出（含 `contentTypeOf`/`resolveBoardFile`），路由与能力调用方零改动；服务导出超限仍为 0；`code-health` 允许清单用 `--prune` 移除 `ai/tools.ts`、`services/prototypes.ts` 两条已清零记录。
- 验证：server tsc 0；原型相关 33 条通过；`check:code-health` 环 0/超限 14；duplication/unused 0；`npm run verify` exit 0（893/889/0）。首次全量仅 `defectImport` 时间敏感用例失败，单文件复跑 6/6 通过，重跑 verify 全绿。
- 当前总账：转发器 26、超限 14（前端 11、服务端 3）。
## 步骤④续（2026-12-04）：模型客户端拆分，超限 14 → 13

- `ai/client.ts`（1123）拆为 `client-core.ts`（配置/URL/重试/超时/计费 296）、`client-chat.ts`（非流式 54）、`client-stream.ts`（SSE/思考闩锁/流式 313）、`client-json.ts`（JSON 修复/截断抢救/jsonCompletion 302）、`client-embedding.ts`（向量端点与缓存 149）。
- 主文件只保留 29 项 public API 再导出；`ai/client.js` 调用方零改动。
- 验证：server tsc 0；aiClient/aiGate/aiTimeout/jsonRecovery/jsonSalvage/aiUsage 38 条通过；duplication/unused 0。
- 当前总账：转发器 26、超限 13（前端 11、服务端 2）。

## 步骤④续（2026-12-04）：知识库检索拆分，超限 13 → 12

- `ai/rag.ts`（873）拆为 `rag-core.ts`（类型/分块/指纹/端点熔断 159）、`rag-sync.ts`（项目/需求/用例/记忆同步与脏队列 192）、`rag-jobs.ts`（向量任务/回填/索引调度 127）、`rag-search.ts`（关键词+向量混合检索 346）；主文件保留 23 项 public API 再导出。
- 验证：server tsc 0；ragDirtyQueue 6 条、regressionAiMatch 7 条通过；duplication/unused 0。
- 当前总账：转发器 26、超限 12（前端 11、服务端 1）。

## 步骤④续（2026-12-04）：用例生成拆分，服务端超限清零（12 → 11，全部为前端）

- `ai/caseDesign.ts`（1834）拆为 `caseDesign-{pointsA,pointsB,scenarios,plan,generate,report,failures}.ts`：测试点提取 498、按点提取 153、场景 197、批次规划 200、用例生成 220、带报告生成 518、失败分析 29；主文件保留 36 项 public API 再导出。
- 验证：server tsc 0；用例分块/批次/断点/前置条件/事实评估/JSON 恢复 27 条通过；duplication/unused 0；`check:code-health` 超限 11（全部前端）、service 导出 0。
- 当前总账：转发器 26、超限 11（前端 11、服务端 0）。
## 步骤⑤前端（2026-12-04）：接口定义工作台拆分，超限 11 → 10

- `features/api-test-definition/ui/DefinitionWorkbench.tsx`（1562）拆出 `definitionTypes.ts`（共享类型 132）、`SyncCaseModal.tsx`（同步确认 86）、`DefinitionDetail.tsx`（详情五页签 377）、`DefinitionEditor.tsx`（编辑抽屉 178）、`OpenApiImportModal.tsx`（OpenAPI 导入 153）、`DefinitionContentTabs.tsx`（API/CASE/MOCK 列与内容）、`DefinitionNav.tsx`（目录树）、`DefinitionHistoryTab.tsx`、`DefinitionReferencesTab.tsx`；主文件 394。
- `features/api-test-definition/index.ts` 的 `ApiDefinition` 公共导出改指 `definitionTypes`，其余调用方零改动。
- 验证：web tsc 0、web build 40.9s 通过；`check:frontend-architecture` 基线 0、`check:code-health` 无新增（DefinitionWorkbench 移出基线）。
## 步骤⑤前端（2026-12-04）：需求阅读器工具/展示部件下沉（1559 → 1301）

- `features/requirement-reader/ui/RequirementReader.tsx` 拆出 `lib/readerText.ts`（序号归一、章节↔需求点匹配、剪贴板取图、批注 DOM 包裹/解包）与 `ui/readerParts.tsx`（章节正文、原型缩略条、目录行、批注图片条、@ 高亮）。
- 仅结构搬移，阅读器行为与 DOM 结构不变；主组件仍保留滚动/检索/批注状态机（下一步按 model hook 拆分）。
- 验证：web tsc 0；web build 2m06s 通过；frontend-arch 基线 0；unused/duplication 0。
## 步骤④⑤（2026-12-04）收口快照

- `npm run verify` **exit 0**：12 步全绿，895 tests / 891 pass / 0 fail；两端 tsc/build 通过；architecture/frontend-arch 基线 0；duplication/unused 0；service 导出超限 0。
- `check:code-health`：超限 **10**，全部为前端存量大件（页面阈值 300 / 组件 400）：ApiTestPage 2151、Regression 2098、TestPointWorkbenchDrawer 2038、RequirementsPage 1954、AiPanelPage 1547、ProtoDocDraftModal 1498、VersionDetail 1314、RequirementReader 1302、RequirementScenarioModal 1186、SettingsPage 1114。
- 服务端超限文件 0；转发器 26。剩余前端需要按「model hook / ui 子组件 / widgets 装配」深拆，不能再用整块搬移一次清零。
## 步骤⑤前端（2026-12-07）：需求阅读器清零，超限 10 → 9

- `features/requirement-reader/ui/RequirementReader.tsx` 1559 → **312**：新增 `model/{useReaderDocument,useReaderScroll,useReaderAnnotations}.ts`（章节派生/检索匹配、滚动定位与覆盖层、批注与留言线程），`ui/{ReaderHeader,ReaderToc,ReaderDocument,AnnotationPanel,SelectionBar,readerParts,annotationConstants}.tsx`，`lib/readerText.ts`。
- 行为保持不变：滚动仍走原生监听 + rAF + 偏移表二分，批注覆盖层仍在同一 effect 内先批注后检索；批注线程/暂存图片/@联想随 hook 迁移，props 显式传递。
- 验证：web tsc 0；web build 33.9s；frontend-arch 基线 0；unused/duplication 0；`check:code-health` 超限 **9**（原 10），service 导出 0。
- 收口验证（2026-12-07）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限 9（全部前端），service 导出 0。剩余：ApiTestPage 2151、Regression 2098、TestPointWorkbenchDrawer 2038、RequirementsPage 1954、AiPanelPage 1547、ProtoDocDraftModal 1498、VersionDetail 1314、RequirementScenarioModal 1186、SettingsPage 1114。
## 步骤⑤前端（2026-12-07）：业务场景工作台清零，超限 9 → 8

- `features/requirement-scenario/ui/RequirementScenarioModal.tsx` 1186 → **165**：新增 `model/useScenarioData`（列表/选中/E2E 未覆盖集合）、`useScenarioCrud`（增删改 + AI 提取/草案采纳）、`useScenarioCaseFlow`（单场景/批量生成、预检、导入、任务恢复与轮询）；`ui/{ScenarioListPane,ScenarioDraftReview,ScenarioDetailPane,ScenarioDialogs,ScenarioTags}`；`config/scenarioKinds` 收口类型常量。
- 行为不变：提取/批量任务仍为 2s 轮询 + 打开时 latest 恢复 + 消费幂等；生成结果滚动、批量失败重试、预检复用分支原样保留。
- 验证：web tsc 0；web build 1m58s；frontend-arch 0；unused/duplication 0；`check:code-health` 超限 **8**。
- 收口验证（2026-12-07 第二轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限 **8**（全部前端）。剩余：ApiTestPage 2151、Regression 2098、TestPointWorkbenchDrawer 2038、RequirementsPage 1954、AiPanelPage 1547、ProtoDocDraftModal 1498、VersionDetail 1314、SettingsPage 1114。
## 步骤⑤前端（2026-12-07）：系统设置页清零，超限 8 → 7

- `widgets/settings-workspace/ui/SettingsPage.tsx` 1114 → **6**（只留入口）：全部状态/加载/操作迁入 `model/useSystemSettings.ts`（519 行，13 个标签页共用的状态与处理器原样搬移），Tabs 装配迁入 `ui/SettingsTabs.tsx`（593），审计日志页签再拆 `ui/SettingsAuditTab.tsx`。
- 行为不变：仍是页面挂载即加载 AI/用户/角色/成员/备份/配置，懒挂载不引入；通知设置可见性判定、审计表体 ResizeObserver 均保留。
- 验证：web tsc 0；web build 36.6s；frontend-arch 0；unused/duplication 0；`check:code-health` 超限 **7**。
- 收口验证（2026-12-07 第三轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限 **7**（全部前端）。剩余：ApiTestPage 2151、Regression 2098、TestPointWorkbenchDrawer 2038、RequirementsPage 1954、AiPanelPage 1547、ProtoDocDraftModal 1498、VersionDetail 1314。
## 步骤⑤前端（2026-12-07）：版本详情页清零，超限 7 → 6

- `pages/VersionDetail.tsx` 1314 → **6**（只装配）：新增 `widgets/version-workspace`：
  - `model/versionDetailShared.ts`（筛选类型、阶段/准出常量、`latestResultOf`/`recordsByCase`/`parseExitCriteria`）
  - `model/useVersionDetail.tsx`（531 行：加载、用例/轮次筛选、选择、轮次计划/关闭、成员/指派/风险/状态导入/AI 抽屉）
  - `ui/VersionDetailView.tsx`（460：PageFrame + Tabs 页签）、`ui/VersionDialogs.tsx`（444：协作成员/分配/复制版本/轮次/风险/导入状态等弹窗）、`ui/versionCaseColumns.tsx`（用例列定义）
  - `index.ts` 仅导出 `VersionDetailView`，页面经 public API 导入。
- 行为不变：轮次创建范围冻结、准出缺口豁免、表格 ResizeObserver 高度、弹窗表单提交路径均原样保留。
- 验证：web tsc 0；web build 43.8s；frontend-arch 0（新增切片 index）；unused/duplication 0；`check:code-health` 超限 **6**。
- 收口验证（2026-12-07 第四轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限 **6**（全部前端）。剩余：ApiTestPage 2151、Regression 2098、TestPointWorkbenchDrawer 2038、RequirementsPage 1954、AiPanelPage 1547、ProtoDocDraftModal 1498。
## 步骤⑤前端（2026-12-07）：原型需求草稿弹窗清零，超限 6 → 5

- `features/prototypes/ProtoDocDraftModal.tsx` 1498 → **229**：新增
  - `model/protoDocTypes.ts`（类型/常量）、`lib/protoDocDraftHelpers.ts`（章节 uid、计划签名、默认落库目标、错误文案）
  - `model/useProtoDocFlow.ts`（398：选择原型/画板、启动生成、任务轮询与恢复）
  - `model/useProtoDocPlan.ts`（314：服务端去重校验、章节动作、冲突闭环）
  - `model/useProtoDocConfirm.ts`（171：确认落库、409 冲突/目标不匹配处理、任务消费）
  - `ui/ProtoDocSelectStep.tsx`（第一步）、`ui/ProtoDocPreviewStep.tsx`（预览/冲突/落库）
- 行为不变：latest 恢复、轮询、草稿内同标题合并、逐章 update/add/skip、409 二次校验与画板混写守卫均保留。
- 验证：web tsc 0；web build 1m01s；frontend-arch 0；unused/duplication 0；`check:code-health` 超限 **5**。
- 收口验证（2026-12-07 第五轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限 **5**（全部前端）。剩余：ApiTestPage 2151、Regression 2098、TestPointWorkbenchDrawer 2038、RequirementsPage 1954、AiPanelPage 1547。
## 步骤⑤前端（2026-12-07）：AI 工作台 MCP/Skills 标签页拆出（1547 → 1236，未清零）

- `widgets/ai-workspace/ui/AiPanelPage.tsx` 拆出 `ui/AiMcpTab.tsx`（外接 MCP 管理、本系统被接入授权、McpEditModal）与 `ui/AiSkillsTab.tsx`（Skills 列表/编辑/导入）；两页签自持状态与加载。
- 页面的 `/resume` 技能联想仍需技能清单，暂保留一份只读拉取（Skills 标签页编辑后需重新进入页面刷新联想，属已知小回归，后续随 Assistant 拆分收口）。
- 主页面仍 1236 行（assistant 对话 + 用例生成 + 失败分析 + 产物区）。下一步按 `useAiChatWorkbench` / `useAiCaseGeneration` / `useAiRoundAnalysis` + `AssistantTab/Dialogs` 深拆，目标 ≤300。
- 验证：web tsc 0；web build 37.6s；frontend-arch 0；unused/duplication 0；code-health 超限仍 5。
- 收口验证（2026-12-07 第六轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限仍 **5**（AiPanelPage 已降至 1236，未清零）。
## 步骤⑤前端（2026-12-07）：AI 用例生成面板出栈（1236 → 883，未清零）

- `AiPanelPage.tsx` 的测试点提取/用例生成日志（含生成轮询、预检、模板/模块/端加载、用例表列）迁入 `model/useAiCaseGeneration.tsx`（315 行）；页面通过 `useAiCaseGeneration({ projectId, message, completeRefTodos })` 消费。
- 生成面板与聊天共用的 `completeRefTodos` 上移到 hook 之前，避免 TDZ；用例表列随 hook 返回。
- 剩余 883 行：assistant 对话/任务持久化/产物恢复 + 失败分析 + 助手 JSX/弹窗。下一步 `useAiChatWorkbench` + `useAiRoundAnalysis` + `AssistantTab/Dialogs`。
- 验证：web tsc 0；web build 33.6s；frontend-arch 0；unused/duplication 0；超限仍 5。
- 收口验证（2026-12-07 第七轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限仍 **5**（AiPanelPage 883）。
## 步骤⑤前端（2026-12-07）：AI 工作台清零，超限 5 → 4

- `AiPanelPage.tsx` 1547 → **46**（只装配 Tabs）：新增
  - `model/useAiWorkbench.tsx`（490）：任务列表/会话引擎宿主/产物持久化/失败分析/技能联想/空态小球
  - `model/useAiCaseGeneration.tsx`（315）：提取测试点、用例生成轮询/预检/导入
  - `ui/AssistantTab.tsx`（333）：AI 助手对话页签
  - `ui/AssistantDialogs.tsx`（202）：提取/生成/分析/预检弹窗
  - 之前已拆出的 `ui/AiMcpTab.tsx`、`ui/AiSkillsTab.tsx`
- 组件统一接收 `ctx: ReturnType<typeof useAiWorkbench>`，避免 any 导致的隐式 any；页面仅 `const { tab, setTab } = wb`。
- 行为不变：会话引擎宿主回调只注册一次、产物 500ms 防抖落库、切项目重置、打开任务恢复产物、失败分析/报告草稿、/resume 与 @ 技能联想均保留。
- 验证：web tsc 0；web build 42.0s；frontend-arch 0；unused/duplication 0；`check:code-health` 超限 **4**。
- 收口验证（2026-12-07 第八轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限 **4**（全部前端）。剩余：ApiTestPage 2151、Regression 2098、TestPointWorkbenchDrawer 2038、RequirementsPage 1954。
## 步骤⑤前端（2026-12-07）：需求管理页清零，超限 4 → 3

- `RequirementsPage.tsx` 1954 → **157**：新增 `widgets/requirement-workspace` 内
  - `model/requirementsShared.ts`（筛选/排序类型、常量、`rawSavedText`）
  - `model/useRequirementsCore.tsx`（445）：文档/需求点加载、文档与需求点编辑、AI 润色、删除影响、行内展开基础状态
  - `model/useRequirementsPointTools.tsx`（~300）：行内追溯展开、详情抽屉、测试点工作台/批量生成/质量/摘要深链
  - `model/useRequirementsDocTools.tsx`（~510）：导入导出、结构化任务、AI 纠偏计划、覆盖统计、原文入口
  - `model/useRequirementsViewCallbacks.tsx`：传给 memo 子组件的稳定回调
  - `model/requirementsView.ts`：视图上下文组合类型
  - `ui/RequirementsPanes.tsx`（文档列表 + 需求点工作台）、`ui/RequirementsDialogs.tsx`（编辑/导入/分析等弹窗）
- 页面只做四件事：调三个 hook + 回调 hook，`view` 透传给两个组件，PageFrame 头部动作保留。
- 验证：web tsc 0；web build 43.4s；frontend-arch 0；unused/duplication 0；`check:code-health` 超限 **3**。
- 收口验证（2026-12-07 第九轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限 **3**（全部前端）。剩余：ApiTestPage 2151、Regression 2098、TestPointWorkbenchDrawer 2038。
## 步骤⑤前端（2026-12-07）：测试点工作台第一步出栈（2038 → 1687，未清零）

- `TestPointWorkbenchDrawer.tsx` 拆出 `model/workbenchShared.ts`（类型/常量/纯函数：composeClientDetail、toTestPoint、buildProtoGroups、pipelineStep 等）与 `ui/TestPointRow.tsx`（虚拟列表行），index 的 `WorkbenchScope` 类型改指 shared。
- 剩余 1687 行仍是状态机：作用域派生、保存/评审、后台提取轮询、生成/导入互相引用 `startTaskPolling` 等后置回调，机械切 hook 会 TDZ/循环依赖。下一步用 ref 桥接跨 hook 回调或先拆状态 store，再按核心/提取/生成三段出栈。
- 验证：web tsc 0；web build 30.5s；frontend-arch 0；unused/duplication 0；超限仍 3。
- 收口验证（2026-12-07 第十轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限仍 **3**（ApiTestPage 2151、Regression 2098、TestPointWorkbenchDrawer 1687）。
## 步骤⑤前端（2026-12-07）：测试点工作台清零，超限 3 → 2

- `TestPointWorkbenchDrawer.tsx` 2038 → **387**（feature 阈值 400）：
  - `model/workbenchShared.ts`（类型/常量/纯函数）、`ui/TestPointRow.tsx`（虚拟行）
  - `model/useWorkbenchData.tsx`（334）：全部状态、作用域派生、数据子集、保存/评审前置；用 `*Ref` 桥接后置回调
  - `model/useWorkbenchExtraction.tsx`（320）：AI 提取/原型提取、任务轮询与合并
  - `model/useWorkbenchSave.tsx`（320）：保存/删除/归属/评审 + 生成任务轮询
  - `model/useWorkbenchGenerate.tsx`（303）：发起生成、深链恢复、重试
  - `model/useWorkbenchList.tsx`（333）：导入草稿、行编辑、虚拟列表项渲染
- 组件仅调 5 个 hook、装配 `view`、渲染 Drawer。
- 验证：web tsc 0；web build 1m04s；frontend-arch 0；unused/duplication 0；`check:code-health` 超限 **2**。
- 收口验证（2026-12-07 第十一轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限 **2**（ApiTestPage 2151、Regression 2098）。
## 步骤⑤前端（2026-12-07）：变更回归页清零，超限 2 → 1

- `pages/Regression.tsx` 2098 → **75**：新增 `widgets/regression-workspace`：
  - `model/regressionShared.tsx`（筛选类型/常量/formatDateTime/reasonTags）、`regressionView.ts`（上下文交叉类型）
  - `model/useRegressionData.tsx`（431）：配置/推送/批次加载、筛选状态；`webhook` 加载用 ref 桥接
  - `model/useRegressionReview.tsx`（325）：筛选/详情/候选评审/批量生成
  - `model/useRegressionConfig.tsx`（350）：批次详情、仓库/连接/规则/同步设置
  - `model/useRegressionExpand.tsx`：行内展开与轮询刷新
  - `ui/RegressionPanes.tsx`（549）：推送历史/批次/仓库与规则三页签；`ui/RegressionDialogs.tsx`（590）：评审抽屉与全部弹窗
  - `index.ts` 显式导出，页面只经 public API 导入
- 验证：web tsc 0；web build 23.6s；frontend-arch 0；unused/duplication 0；`check:code-health` 超限 **1**。
- 收口验证（2026-12-07 第十二轮）：`npm run verify` exit 0，896 tests / 892 pass / 0 fail；超限 **1**（ApiTestPage 2151）。

## 步骤⑤前端（2026-12-07）：接口测试页清零，超限 1 → 0

- `widgets/api-test-workspace/ui/ApiTestPage.tsx` 2151 → **388**：
  - `model/apiTestShared.tsx`（336）：页面类型、方法/运算符常量、URL/键值/断言解析、`TruncatedText`、`PostmanScriptsPanel`。
  - `model/useApiTestCollection.tsx`（465）：主视图切换、集合树/文件夹、标签页、地址↔参数同步、侧栏宽度持久化。
  - `model/useApiTestSend.tsx`（255）：发送、保存/另存/自动化资产、历史预览、变量面板、快捷键。
  - `model/useApiTestPage.tsx`（55）：组合上述 hook，派生请求体模式/计数/响应视图，提供剪贴板与下载。
  - `ui/ApiTestCollectionTree.tsx`（194）：文件夹树、用例行、右键菜单、空态。
  - `ui/ApiTestRequestTabs.tsx`（335）：文档、参数、请求头、请求体、断言、脚本六个页签与 form-data/urlencoded 编辑器。
  - `ui/ApiTestResponsePane.tsx`（235）：响应状态/大小/断言/脚本运行/响应头。
  - `ui/ApiTestDialogs.tsx`（202）：保存、新建文件夹、移动、重命名弹窗 + 变量抽屉/环境管理/Postman 导入/AI 解析。
- 页面只组合 `useApiTestPage`、构造 `buildRequestTabs(view)` 并装配 `PageFrame`；`scripts/code-health-allowlist.json` 中该文件条目已由 `--prune` 清除。
- 验证：web tsc 0；`check:code-health` 超限 **0**；architecture/frontend-arch/unused/duplication 均 0；`npm run verify` exit 0（896 tests / 892 pass / 0 fail）。

## 步骤④后端（2026-12-07）：AI 过渡转发器 26 → 16（零引用项清零）

- 删除 10 个无外部引用的 AI 过渡转发器（实现均已在 `modules/ai` 内）：
  `services/aiAttachments`、`services/aiCaseOptimize`、`services/aiChat`、`services/aiDesign`、`services/aiModuleCatalog`、`services/aiTodos`、`services/aiWorkTasks`、`repositories/aiUsage`、`repositories/aiTodos`、`repositories/aiOptimizations`。
- 剩余 16：需求域 5 个（被 append-only 迁移文件引用，不能改调用方）+ AI 域 11 个（有外部引用）。
- 尝试把 11 个 AI 转发器的调用方统一改指 `modules/ai/index`：tsc 与服务端测试可通过，但 index 作为 barrel 会急切加载全部服务/仓储与 routes，触发 `ai ↔ cases/defects/settings` 的模块级循环，被 `check:code-health` 阻断，已整体回滚。
- 结论：AI 转发器清零的前置条件是「能力级 public 入口」——index 不导出 router、模块间只依赖窄契约；或把 `ai/*` 适配层整体迁入模块内部。纯路径替换不可行，留作下一批能力边界重构。
- 验证：`npm run verify` exit 0，896 tests / 0 fail；超限 0；环 0；转发器 **16**（原 26）。

## 步骤④后端（2026-12-07 续）：AI 转发器 16 → 8

- `modules/ai/index.ts` 改为**纯业务 public API**：不再导出 router；router 由组合根经新增过渡入口 `routes/ai.ts` 引入。
- 7 个只被 `ai/*` 适配层引用的仓储转发器改为直接走 `modules/ai/index`：`aiTools`、`aiCapabilities`、`aiWorkTasks`、`aiAttachments`、`aiToolsPrototype`、`aiRag`、`aiVectorJobs`（文件已删除）。
- `aiCapabilityContext`、`aiUsage` 两个服务转发器：调用方全部改为 `modules/ai/index`，含 `modules/cases`、`modules/defects`、`modules/settings`；两个旧文件已删除。
- 关键前提：AI index 不再有任何指向其他模块 index / routes 的边，因此模块服务导入 AI index 不会形成环（本次 `check:code-health` 环 0）。
- 剩余 8 个转发器及原因：
  - 需求域 5 个：被 append-only 迁移文件引用，不能改调用方。
  - `repositories/aiToolsQuery`：AI 查询仓储依赖 `modules/defects/index` 的 `defectListWhere`；若改走 AI index 会形成 `ai ↔ defects` barrel 环。
  - `repositories/aiToolsWrite`：同上，依赖 `modules/cases/index` 的 `updateCaseRow`。
  - `routes/ai.ts`：组合根路由入口（index 保持业务纯度的必要单点）。
- 验证：`npm run verify` exit 0，896 tests / 0 fail；超限 0；环 0；转发器 **8**。

## 步骤④后端（2026-12-07 续二）：转发器 8 → 4，引入模块窄契约 `public.ts`

- 新增模块窄契约入口 `modules/<d>/public.ts`：与 `index.ts` 同为合法跨模块目标；门禁同时收紧——public 内禁止导入路由、禁止跨模块依赖、禁止 SQL/`db.prepare`，保证契约是叶子。
- 新增 3 个契约并删除 4 个过渡转发器：
  - `modules/requirements/public.ts`：需求文档读取/写回、场景 E2E 源、分类模块回填；调用方含 AI 适配层、MCP、用例导入与原型服务。删除 `repositories/requirements.ts`、`services/requirementModules.ts`。
  - `modules/defects/public.ts`：`defectListWhere` + 类型；`aiToolsQuery` 改依赖该契约。
  - `modules/cases/public.ts`：`updateCaseRow` + 类型；`aiToolsWrite` 改依赖该契约。
  - `aiToolsQuery`、`aiToolsWrite` 纳入 `modules/ai/index` 公共导出，`ai/*` 适配层改走 index；删除两个旧转发器。
- 剩余 4 个：
  - `services/requirementPointMatch.ts`、`services/requirements/protoPoints.ts`：被 append-only 迁移文件直接引用，不可删除。
  - `services/requirements/structure.ts`：仍被全局 `services/extractionTasks.ts` 使用（该服务反向被需求路由引用，不能改指模块 index）。
  - `routes/ai.ts`：组合根路由入口。
- 验证：`npm run verify` exit 0，896 tests / 0 fail；超限 0；环 0；转发器 **4**（起点 26）。

## 步骤④后端（2026-12-07 续三）：转发器 4 → 2，组合根路由显式化

- 新增 `modules/ai/public.ts` 窄契约（仅用量记账服务）；`ai/client-core`、`ai/client-stream` 改走该契约，切断「requirements public → structure → ai/client → ai/index」的潜在环。
- `structureRequirementDoc` 纳入 `modules/requirements/public.ts`，删除 `services/requirements/structure.ts`；`requirementStructure` 测试改为直接引用模块内部实现。
- 组合根规则显式化：仅 `server/src/index.ts` 允许单点导入 `modules/<d>/routes*` 做 HTTP 装配；删除 `routes/ai.ts`，组合根直接引入 `modules/ai/routes.js`。
- 剩余 2 个过渡转发器，均为 append-only 迁移文件直接引用、不可删除：
  - `services/requirementPointMatch.ts`（迁移 081/096）
  - `services/requirements/protoPoints.ts`（迁移 081）
- 验证：`npm run verify` exit 0，896 tests / 0 fail；超限 0；环 0；转发器 **2**（起点 26，已达机械地板）。

## 步骤⑤前端（2026-12-08）：错误文案收口与模块路由出口清理

### 前端：错误文案唯一事实源收口

- 19 个文件、50 处 `error?.response?.data?.message || '兜底'` 手写提取改为 `errorText(error, '兜底')`（`web/src/shared/lib/errorText.ts` 为唯一事实源）；`requirement-coverage-audit` 同时移除 `AxiosError` 类型导入与本地错误形状断言。
- 保留的合法例外：`shared/api/client.ts`（全局拦截器与上传错误出口）、`pages/McpAuthorize.tsx`（OAuth `error_description` 协议字段）、`shared/lib/errorText.ts` 本体；`CollaborationWorkspace` 的 `response.data.blockers` 是结构化数据读取，不是文案提取。
- 门禁收紧：`check-code-health` 的 `error-response-extraction` 由只匹配 `.error` 扩展为同时匹配 `.error | .message`，新增手写提取立即阻断；当前命中 0。

### 后端：模块 index 不再导出路由，组合根单点装配

- 7 个模块 `index.ts` 移除 `*Router` 导出（`apitest`、`automation`、`cases`、`defects`、`execution`、`requirements`、`settings`）；AI index 移除遗留的 `capabilityContext/sendCapabilityError` 路由辅助导出（无外部调用方，路由内部直接 import `./capabilities.js`）。
- 组合根 `server/src/index.ts` 改为直接导入 `modules/<d>/routes.js`（`apitest` 另有 `routes/definitions.js`）；`automation` 的调度器仍从模块 index 导入，router 单独从 `routes.js` 导入。
- `attachmentFileReferenced` / `unlinkAttachmentFile` 从 `modules/execution/routes/attachments.ts` 下沉到 `modules/execution/services/attachmentFiles.ts`（`THUMB_DIR` 一并迁出），需求批注路由仍经 `modules/execution/index.js` 复用；执行 index 不再引用 routes。
- 门禁收紧：`check-architecture` 新增 `modules.index.routes-import`——模块 `index.ts` 一旦 import/export `./routes*` 即阻断；当前 0 违规。
- 测试适配：11 个路由级测试从 `modules/<d>/index.js` 改取 `modules/<d>/routes.js`（`apitest` 的定义路由取 `routes/definitions.js`），与组合根装配口径一致；非路由符号仍走 index。
- 结果：模块 barrel 不再急切加载路由，跨模块引用 index 的循环风险进一步降低；HTTP 装配仍是组合根唯一职责。

### 后端：系统管理员判定与 settings KV 归属收口

- 新增 `server/src/auth.ts` 的 `isSystemAdminUser(user)` 作为平台系统管理员唯一判定入口；AI 路由、AI 附件路由、需求场景路由、统计服务共 6 处直接读 `is_system_admin` 改为调用该函数，行为保持为 `=== true`。
- `check-code-health` 的 `admin-role-check` 收紧为只匹配真实布尔判定（`role === 'admin'` / `is_system_admin === true`），并把 `server/src/auth.ts` 登记为唯一事实源例外；基线中的 `admin-role-check` 条目已清零 prune。
- `repositories/settingsStore.ts` 迁入 `modules/settings/repositories/settingsStore.ts`，settings 模块拥有 settings 表读写；新增 `modules/settings/public.ts` 窄契约，`qualityDigest`、`notificationRetention` 两个全局服务改经契约复用，旧文件删除。
- 结果：`modules/settings` 不再经全局仓储转发 settings KV；模块持久化边界再前进一步。

### 后端：缺陷/用例/执行仓储归属（2026-12-08 续）

- `repositories/defectComments.ts`、`repositories/zentao.ts` 迁入 `modules/defects/repositories/`（`comments.ts`、`zentao.ts`），评论服务与禅道编排、`layeredRepositorySinks` 测试改本地引用。
- `repositories/caseIdentifier.ts` 迁入 `modules/cases/repositories/identifier.ts`；扩展 `modules/cases/public.ts` 导出标识读写，`services/caseIdentifier` 改走窄契约（避免 cases index → 服务 → 全局服务 → index 的回环）。
- `repositories/caseExecutionEvidence.ts` 迁入 `modules/execution/repositories/evidence.ts`；新增 `modules/execution/public.ts`，`services/caseExecutionEvidence` 改走契约。
- 结果：模块引全局仓储文件数 **30 → 28**；剩余均为 projects/modules/versions/executionAccess/regression 等跨域共享叶子，需随项目/版本/通知等新模块批次处理。

### 后端：新增 organizations / mcp 模块（2026-12-08 续二）

- 新增 `modules/organizations`：`routes.ts`（组织 HTTP 适配）、`services/organizations.ts`（组织/成员/项目归属用例）、`repositories/organizations.ts`（SQL）；`public.ts` 暴露 `findActiveUserById/findUserDisplayName/findUserStatus`，设置仓储、AI 写工具与 projects/versions/workspace 的再导出改走契约；组合根与组织测试改指模块路由。
- 新增 `modules/mcp`：`routes.ts`（MCP 配置 CRUD 与能力刷新）、`services/mcp.ts`（校验/能力刷新编排）、`repositories/mcp.ts`（配置读写）；`public.ts` 暴露 `listMcpConfigs`，`ai/mcp.ts` 改走契约；组合根与 MCP 配置/安全边界测试改指模块路由。
- 全局层继续收缩：`routes/` 23 → 21，`repositories/` 62 → 58；模块数 8 → 10。新模块服务仍复用全局横切服务（`services/backup`、`ai/mcp`），属迁移期基线。
- 兼容并行改动：`LatestVersionRow` 的 `latest_round_id/latest_round_name` 改为可选，避免 `projectOverview` 的可选覆盖触发 TS2430；仅类型收紧/放宽，无运行时行为变化。

### 后端：新增 skills / collaboration 模块（2026-12-08 续三）

- 新增 `modules/skills`：`routes.ts`（上传/导入/文件读取）、`services/skills.ts`（校验、落库、SKILL.md 同步）、`repositories/skills.ts`（SQL）；`public.ts` 暴露 `listSkillFilesBySkillIds`，`ai/skills.ts` 改走契约；组合根与 skills 测试改指模块路由。
- 新增 `modules/collaboration`：`routes.ts`（迭代/开发任务/发布门禁）、`services/collaboration.ts`（用例编排/权限/审计）、`repositories/collaboration.ts`（SQL）；`public.ts` 暴露 AI 工具需要的迭代/任务/成员检查读取（9 个函数），`ai/planTools`、`ai/queryToolsExtended`、`services/aiPlan` 改走契约；组合根改指模块路由。
- 全局层继续收缩：`routes/` 21 → 19，`services/` 90，`repositories/` 56；模块数 10 → 12。新模块服务仍复用全局横切服务（`services/backup`、`services/defectWorkflow`、`ai/skills`），属迁移期基线。

### 后端：平台审计模块（2026-12-08 续四）

- 新增 `modules/platform`：`services/audit.ts` 承接 `logAudit`/`logAuditAsync`（SQLite 同步写 / MySQL 串行队列两条路径），`public.ts` 与 `index.ts` 只暴露审计写入，无路由。
- 78 个文件（42 个模块文件 + AI/MCP 适配层 + 全局服务/路由）从 `services/backup` 改走 `modules/platform/public`；`services/backup` 只保留备份职责，`logAudit` 内部改经 platform 契约。
- `rbac.ts` 仍直接使用全局 `repositories/audit.ts` 的 `queueAuditLog`（共享叶子）：若 rbac 改走 platform public，会形成 `rbac → platform → db → seed → rbac` 的 TDZ 环（已实测复现后回退）。
- 结果：模块引全局 `services/` 文件数 **67 → 41**；模块数 12 → 13。

### 后端：用例标识服务归 cases 模块（2026-12-08 续五）

- `services/caseIdentifier.ts` 迁入 `modules/cases/services/caseIdentifier.ts`，改为直接使用模块内 `repositories/identifier.js`；`cases` 的 lifecycle/transfer/update 改本地引用。
- `modules/cases/public.ts` 与 `index.ts` 显式导出 7 个标识函数（build/assign/backfill/toCode），AI 工具、MCP 写工具、组合根及全局 `caseImport/modules/projectCreate/projects` 服务统一改走 `cases/public`。
- 全局 `services/` 文件数 90 → 89；模块引全局 `services/` 41 → 40。模块引全局 `repositories/` 29 → 30（标识服务仍依赖共享 `repositories/modules`），说明模块边界迁移不一定让两个指标同时下降，需分别度量。

### 后端：用例适用端服务归 cases 模块（2026-12-08 续六）

- `repositories/caseEndpoints.ts` 与 `services/caseEndpoints.ts` 迁入 `modules/cases/`（repository + service 同位），cases 内 lifecycle/update 改本地引用。
- `modules/cases/public.ts` 与 `index.ts` 导出 8 个适用端函数（ids/set/replace/round 实例展开/名称解析/term 解析）；execution、AI 工具与 MCP 写工具改走 `cases/public`。
- 全局 `services/` 文件数 89 → 88，`repositories/` 56 → 55；模块引全局 `services/` 40 → 39。多个调用方已存在 `cases/public` 导入，必须合并为一条（duplication 门禁会拦重复 import）。

### 后端：notifications 域整体归模块（2026-12-08 续七）

- 新增 `modules/notifications`：路由、通知服务、偏好服务、角标计数服务、通知仓储与偏好仓储共 6 个文件整体迁入。
- `public.ts` 暴露业务侧需要的创建/失败通知、偏好读写、计数与列表读取、保留期删除、提醒清理；仓储 `listNotifications` 与服务同名，契约中以 `listNotificationRows` 别名导出，AI 查询工具改用具名别名。
- 调用方更新：8 个模块服务、10 个全局服务（caseReview/extractionTaskRuntime/performanceRunner/projectMember/qualityDigest/roundSchedule/versions/gitlab sync/prototype autoSync 等）、AI 工具、workspace/retention 与 5 个测试。
- 结果：模块数 13 → 14；全局 `services/` 88 → 85、`repositories/` 55 → 53；模块引全局 `services/` 39 → 35。

### 后端：分页与用例步骤工具归位（2026-12-08 续八）

- `services/pagination.ts` 迁到 `http/pagination.ts`（分页参数来自不可信查询串，属 HTTP 边界工具），7 个模块/路由/测试调用方更新；不再占用 service 层。
- `services/caseSteps.ts` 迁入 `modules/cases/services/caseSteps.ts`，`cases/public` 与 `index` 导出 `normalizeSteps/sameSteps/splitSteps`；execution 两个服务与全局 `caseImport` 改走 `cases/public`（caseImport 的 import 与 re-export 合并，避免重复 import）。
- 结果：全局 `services/` 85 → 83；模块引全局 `services/` 35 → 30。

- 新增 `modules/decisions`：决策运行仓储/服务归入独立域；cases/defects 仓储经 `decisions/public.ts` 读取创建时间，AI/cases/defects/requirements 服务经模块 index 记录、读取与判 stale。

### 后端：自动化执行内核归 automation 模块（2026-12-08 续九）

- `services/automationShared.ts`（172 行：变量加解密、插值、断言、URL 解析、环境变量加载）迁入 `modules/automation/services/`。
- `modules/automation/public.ts` 与 `index.ts` 导出 11 个函数和 4 个类型；automation 四个服务改本地引用，apitest 三个服务与全局 `mockEngine` 改走契约，3 个测试改指模块。
- 结果：全局 `services/` 83 → 82；模块引全局 `services/` 30 → 24；模块引全局 `repositories/` 30 → 31（执行内核仍读取共享 `automationEnvironments` 仓储）。

### 后端：通知留存/模板服务归 notifications 模块（2026-12-09）

- `services/notificationRetention.ts`（留存天数读写 + 已读清理调度器）与 `services/notificationTemplates.ts`（外发模板校验/渲染）迁入 `modules/notifications/services/`；retention 改用本模块仓储与 `settings/public`，templates 改用本模块 `NOTIFICATION_TYPES`。
- `modules/notifications/public.ts` 扩展导出留存与模板共 12 个函数/常量；组合根调度器、feishu/wecom 派发器、settings 服务与 2 个测试改走契约。

### 后端：执行轮次服务归 execution 模块（2026-12-09）

- `services/rounds.ts`（轮次创建/准出评估/用例集同步，352 行）与 `services/roundWrite.ts`（轮次更新/关闭门禁，96 行）迁入 `modules/execution/services/`。
- `modules/execution/public.ts` 扩展导出 8 个轮次函数、2 个写函数、3 组常量与 3 个类型；AI planTools、MCP write/operations、defects regression、gitlab、planDocx、regression batches、versions/versionWrite 与 3 个测试改走契约；execution 内部 core/recordWrite/routes 改本地引用。
- 全局 `services/` 文件数 82 → 79；模块数 14 → 15（decisions）。

### 后端：AI 写工具拆分（2026-12-09）

- `ai/writeTools.ts` 因 import 路径迁移增长到 614 行（超 600 上限）；把 move/delete/restore 用例与模块 CRUD/merge 共 7 个工具拆到 `ai/writeCaseModuleTools.ts`（227 行，工厂函数注入 loadCase/resolveModule/mayWriteAiCase/refreshIdentifier/scheduleProjectIndex/logAudit）；主文件回落 407 行。
- `splitSteps` 改走 `cases/public`（caseImport 的 re-export 转发），清理两侧未使用 import。

- 验证：本批（decisions + 通知留存/模板 + 轮次服务 + AI 写工具拆分）收口时 **`npm run verify` exit 0，12 步全绿，总耗时 1020.7s**：923 tests / 919 pass / 4 skip / 0 fail；两端 tsc、服务端/前端构建、architecture/frontend-arch/duplication/code-health/unused/迁移指纹全部通过。当前结构：模块数 15，全局 `routes/` 18、`services/` 79、`repositories/` 52；模块引全局 `services/` 24、`repositories/` 31。

### 后端：用例模块树归 modtree 模块（2026-12-09）

- `repositories/modules.ts`（模块路径解析、模块树、合并与增删改 SQL）迁入 `modules/modtree/repositories/modules.ts`，新增 `index.ts` 与 `public.ts`；模块无路由，供 AI 工具、MCP、导入管线、缺陷/需求/用例模块与 gitlab 规则读取。
- 22 处 `repositories/modules` 调用方改走 `modules/modtree/public`（深模块内引用按相对路径接入）；`modules/requirements/services/modules.ts` 的分类建树 SQL 仍属需求域仓储，未迁移。
- 重复 SQL 收敛：requirements 仓储 `nextModuleSort` 改为委托 modtree 的 `findMaxModuleSort`；`gitlabRules.ts` 的 `findModuleInProject` 再导出删除，`gitlab.ts` 服务改走契约；`mcpTools.ts` 模块概览改引 `modtree/public`。
- 模块数 15 → 16；全局 `repositories/` 52 → 51、`services/` 79 → 77；模块引全局 `repositories/` 31 → 27（`repositories/modules` 清零）、`services/` 24 → 19。
- 验证：本批（modtree 归位）收口时 **`npm run verify` exit 0，12 步全绿，总耗时 1525.1s**：923 tests / 919 pass / 4 skip / 0 fail；两端 tsc、服务端/前端构建、architecture/frontend-arch/duplication/code-health/unused/迁移指纹全部通过。定向测试（caseImport/管线/moduleOverride/requirementModules/agentToolRegistry）32 通过。

### 后端：缺陷状态常量入口收敛到共享内核（2026-12-09 续三）

- `services/defectWorkflow.ts`（仅转发 `defectStatuses.js` 常量的稳定入口）删除；10 处调用方（AI 写工具、MCP domain/write、collaboration、execution rounds、projectOverview、qualityDigest、reportDocxData、versions、workspace）改直接引用顶层共享内核 `src/defectStatuses.js`。
- 结果：全局 `services/` 77 → 76；模块引全局 `services/` 文件数 19 → 17；`services/defectWorkflow` 不再作为第二份常量出口。
- 验证：`npm run verify` exit 0，12 步全绿，总耗时 909.4s：923 tests / 919 pass / 4 skip / 0 fail；门禁与构建全部通过。缺陷流程/生命周期/通知/轮次准出定向测试 32 通过。

### 后端：复用/相似度/模板/密钥与归一化工具归位（2026-12-09 续四）

- `services/caseReuse.ts` + `repositories/caseReuse.ts`、`services/caseSimilarity.ts` + `repositories/caseSimilarity.ts`、`services/caseGenerationTemplate.ts` 迁入 `modules/cases/`；`cases/public` 扩展复用预检/标题查重/相似度/模板共 15+ 导出（`findSimilarCases/buildCaseSimilarityIndex/fingerprintSimilarity` 等出自 caseSimilarity，`CaseSimilarityIndex/TextSimilarityFingerprint` 类型一并导出）。
- `services/importNormalize.ts`（用例+缺陷导入共用纯工具）迁到 `server/src/lib/importNormalize.ts`；`services/secretBox.ts`（defects + gitlab 共用）迁到 `server/src/lib/secretBox.ts`——跨域纯工具下沉 lib，不归属单一业务模块。
- 调用方更新：AI 能力/MCP/aiDesign/cases query/apitest generationTasks/settings/gitlab 系（connections/shared/webhook/sync）与 4 个测试改走新位置。
- 结果：全局 `services/` 76 → 71、`repositories/` 51 → 49；模块引全局 `services/` 17 → 14；新增 lib 层 2 个纯工具文件。
- 验证：`npm run verify` exit 0，12 步全绿，总耗时 938.4s：923 tests / 919 pass / 4 skip / 0 fail；门禁与构建全部通过。caseImport/相似度/模板/secretBox/gitlab 同步/缺陷导入定向测试 63 通过。

### 后端：剩余纵向切片一次性收口（2026-12-09 续五）

本轮不再按小批停顿，把上一轮盘点剩余的模块→全局依赖一次性迁完；新建 4 个域模块，模块数 16 → 20。

- **prototypes 域**：`repositories/prototypes{Types,Core,Links,Write}.ts` + `services/prototypes/*`（19 文件）+ `routes/prototypes.ts` 迁入 `modules/prototypes/`。因原型服务与需求域双向引用（docMerge/draftPlan/draftConfirm/endpointBinding → requirements/index；requirements 的 write/mixedDocs/pointNormalize → 原型仓储），拆成 `public.ts`（仓储与视觉/同步叶子，供需求/AI/设置使用，不含反向依赖）与 `index.ts`（含草稿/合并编排）；需求侧改走 `prototypes/public`，避免模块索引环。
- **projects 域**：`repositories/projects.ts` 与 projectCrud/Members/Overview/Endpoints/List/Types 迁入 `modules/projects/repositories/`，`index.ts` 显式导出 54 项；`projectVisibility` 谓词与 MCP 项目列表/搜索查询一并归位（`repositories/mcp.ts`），全局 `mcpTools` 不再持有项目 SQL。项目可见性仍是唯一事实源。
- **versions 域**：`repositories/versions.ts` 迁入 `modules/versions/repositories/`，`index.ts` 显式导出 47 项；24 处调用方改走模块契约。
- **tasks 域（新）**：`services/extractionTasks/extractionTaskRuntime/extractionScenarioTasks/caseGenerationCheckpoint` 与 `repositories/extractionTasks` 迁入 `modules/tasks/`，显式导出后台任务/检查点 API；AI 能力、requirements/ai/prototypes 路由与组合根改走 `modules/tasks/index`。
- **cases 域扩展**：`caseImport/caseImportAi/caseImportModules/caseImportParsing` 四段导入管线与 `repositories/caseImport`、`repositories/caseImportAi` 迁入 `modules/cases/`；`caseText` 纯文本工具下沉 `lib/`；`caseGenerationTargets`、`caseImprove` 归 `modules/ai/services`；`qualityDigest` 与 `coverageDigest` 归 `modules/settings`。
- **requirements 域扩展**：`repositories/testpoints.ts`、`repositories/coverage.ts` 迁入模块，`public.ts` 增列点/覆盖读写；全局覆盖服务改走 requirements 契约。
- **execution/automation/settings 收尾**：`repositories/executionRoundCore`、`repositories/rounds`、`repositories/executionAccess` 归 execution；`repositories/automationEnvironments` 归 automation；`services/openApi` + `repositories/openapi`、`services/backup` 归 settings；`serialQueue` 下沉 `lib/`（automation 与性能执行器共用）；`cases/services/filter` 归 cases。
- **结果**：模块引全局 `services/` 14 文件 → **0**；模块引全局 `repositories/` 27 → **2**（`repositories/regression`：缺陷回归与 gitlab 回归批次共用的活动用例查询；`repositories/audit`：rbac 与 platform 审计共用的列级叶子，改走 platform public 会触发 rbac→db→seed TDZ）。全局 `services/` 71 → 54（另有 10 个子目录文件）、`repositories/` 49 → 23、`routes/` 18 → 17。迁移锁定的 2 个转发器（`services/requirementPointMatch.ts`、`services/requirements/protoPoints.ts`）保留：调用方是已发布迁移 081/096（append-only，不能改导入路径）与 2 个直连旧入口的测试。

### 关于 domain 层：按聚合不变量下沉，不做空壳目录（2026-12-09）

`modules/defects/domain/`（fields/labels/snapshot/workflow）是当前唯一需要独立纯规则层的域：状态机、编号、快照组装有明确不变量且被 REST/MCP/导入多入口复用。其余模块的业务规则仍留在 `services/`，原因是尚未形成独立聚合或不变量；在无纯规则可抽时新建 `domain/` 只会产生空壳转发。判定口径沿用 §2.12 四问（谁拥有数据/谁改规则/事务边界/能否独立测试），规则一旦稳定且跨入口复用即下沉 `domain/`，不为对齐目录形状而搬移。

- 验证：`npm run verify` exit 0，12 步全绿，总耗时 419.7s：923 tests / 919 pass / 4 skip / 0 fail；两端 tsc、服务端/前端构建、architecture/frontend-arch/duplication/code-health/unused/迁移指纹全部通过；`architecture-allowlist.json` 与 `frontend-architecture-allowlist.json` 均为空基线。

### 2026-12-10 推送前四路复审与修复

- 场景工作台 FSD 拆分后丢失 `[open, docId]` 重置：`useScenarioCrud` 补草稿/提取任务/待选点/自由步骤清空，`useScenarioCaseFlow` 补生成结果/批量任务清空，避免切文档后把 A 的草稿或批量结果写进 B。
- 阅读器拆分产生两份相同防抖 effect，删除重复实现。
- MySQL 侧清理脚本 `cleanup-measured-backfill-drafts.ts` 时间戳由 UTC `toISOString` 改为 `db.now()` 本地口径，与迁移 132/业务写入一致。
- 契约叶子修正：`execution/repositories/access.ts` 改引 `cases/public`（新增 `ACTIVE_CASE_BY_ID_SQL` 导出），不再经 `cases/index` 拉入整条服务图；`normalizeForMatch` 下沉 `lib/textNormalize`，解除 `cases/public → ai/caseDesign` 依赖。
- 保留项：`requirements/public` 的 `structureRequirementDoc` 是 AI 编排入口，按设计依赖 ai adapter，不按纯叶子处理。

- 2026-12-10 推送前最终验证：`npm run verify` exit 0，12 步全绿，总耗时 1263.4s（机器同时跑审查任务，耗时偏高）：923 tests / 919 pass / 4 skip / 0 fail；两端 tsc、构建、全部门禁通过。
