# AGENTS.md · 常驻门禁层

> 只写两类内容：**违反会炸的事实**、**读代码推不出来的约定**。目标 ≤150 行。
> 完整流程、风险矩阵、交付说明模板、人工自查清单在按需层：[`docs/agent-playbook.md`](docs/agent-playbook.md)。
> 事实源优先级：运行代码 / 接口契约 / 数据库 schema > 本文件。冲突时先修正认知，再判断契约是否要改（走升级，不静默推进）。
> 冲突取舍：安全 > 正确性 > 兼容可回滚 > 交互闭环 > 视觉 > 速度；无法同时满足时停下说明。

## 1. 仓库结构与命令

多包工作区。命令必须带前缀；在根目录对子包源码跑 `tsc` / `node` 属于违规。

| 位置 | 职责 | 安装 | 关键命令 |
|---|---|---|---|
| `/` | 编排、发布、门禁 | `npm install` | `verify` / `build` / `deploy` / `rollback` |
| `server/` | Koa + SQLite 服务端 | `npm --prefix server install` | `npm --prefix server test` |
| `web/` | React + Vite 前端 | `npm --prefix web install` | `npm --prefix web run build` |

- 唯一有效验证：`npm run verify`（两端 tsc + 全量测试 + 两端构建）。「编辑器没红线」不是证据。
- 单个测试：`npx tsx --test server/test/<file>.test.ts`
- 只查类型：`node server/node_modules/typescript/bin/tsc -p server/tsconfig.json --noEmit`（web 换目录）
- 未接入 ESLint / Prettier。格式由 `.editorconfig` + `tsc strict` 兜住，不要自行引入。

**命名与书写（事实惯例，不是偏好）：**

- 字段与列一律 `snake_case`：接口直接透传数据库行（路由中 `created_at` 119 处 vs `createdAt` 2 处），不要为单个端点引入 camelCase 映射层。
- 权限码 `resource.action`（如 `project.member.manage`）；错误码为 `snake_case` 字符串（如 `case_not_found`）。
- 文件：服务端 `camelCase.ts`，React 组件与页面 `PascalCase.tsx`，迁移 `NNN-kebab-case.ts`，样式 `kebab-case.css`。
- CSS：一条声明一行，属性按 布局 → 盒模型 → 排版 → 视觉 排序；魔法数字必须注释依据。

## 2. 架构不变式（违反即线上故障）

2.1 **路由是 Koa，不是 Express。** 入口 `server/src/index.ts` 的 `new Koa()`；用 `route(label, handler)` 打域标签，异常由 `server/src/http/error.ts` 统一出口，async 异常原生捕获。
2.2 路由统一使用 `route(label, handler)`（`server/src/http/route.ts`）；`asyncRoute` 已随 Express→Koa 迁移删除，禁止新增 `(req, res, next)` 风格处理器。
2.3 **分层架构（ADR-0002 强制）：routes → services → repositories → db。**
- `routes/`：只做 HTTP 适配（鉴权、参数读取、响应赋值）；禁止 SQL、禁止 `asyncDb`、禁止直接 import `repositories/`。
- `services/`：用例编排、权限、审计、事务边界；禁止 SQL；查询一律经 repository；只允许 `asyncDb.tx` 开启事务。
- **service 按用例边界拆分，禁止按表/页面聚合。** 一个文件只对应一个子域或用例族；通用工具（JSON/字符串/日期/markdown 处理）不得放 service，下沉到通用工具层；审计、通知、权限等横切能力只经平台模块调用，禁止在业务 service 内复制。
- 单文件导出函数 >30 或行数 >600 视为职责混杂信号，必须拆分或说明；service 间跨子域只经对方公开函数/`services/<domain>/index.ts`，禁止 import 内部实现。
- `repositories/`：业务 SQL 与行映射的唯一落点；禁止 import `routes/`、`services/`、`http/`、`koa`；函数末参 `database: AsyncQueryable = asyncDb`，事务由调用方传 `tx`。
- `db/`：连接、`asyncDb`、migrations、schema；迁移 append-only。`ai/`、`mcpServer/`、`bot/`、`feishu/`、`wecom/` 是适配层，禁止 SQL。
- 依赖只能向下，禁止反向 import。文件命名 `repositories/<domain>.ts`、`services/<domain>.ts`；禁止在 routes 里新建 SQL 常量或查询函数。
- 同步遗留调用方需要的 `*Sync` 仓储函数必须带 `Sync` 后缀并注明过渡；新代码禁止新增同步数据访问。
- 存量基线 `scripts/architecture-allowlist.json` 只能缩小；新增违规不得加入；`npm run check:architecture` 已在 `npm run verify` 中阻断。
2.4 **事务唯一写法：** 事务只在 service 层 `await asyncDb.tx(async (tx) => { ... })`；repository 函数接收 `tx`（`AsyncQueryable`）复用同一连接。禁止 `db.transaction(async () => ...)()`——better-sqlite3 是同步驱动，会在首个 `await` 前提交。禁止嵌套事务，禁止在 routes 开启事务；多语句写操作必须在同一 service 事务内完成。
2.5 **数据库 schema 与迁移（全项目）。**
- 迁移 append-only：任何已发布迁移**禁止编辑、禁止删除**；修复必须新增编号并登记到迁移注册表。禁止手改迁移记录表。
- 基线只服务新库：新表/新列只写迁移，不回写基线（基线 squash 批次除外）；基线不得包含迁移尚未覆盖的列/索引。
- 结构变更必须有等价性校验：新库（基线 + 全量迁移）与旧库升级路径的最终结构必须一致；没有等价性测试不得修改基线。
- 已应用迁移必须可校验内容（checksum）；已应用版本在代码中缺失（被删除）视为启动失败，不得静默跳过。
- 迁移删除、基线 squash 属于 P0：备份生产库、跑等价性校验、人工确认、提供回滚。
2.6 **入口单例：** `asyncDb` 由 `db/connection.ts` 单点创建（含事务串行队列）。禁止第二个 `createAsyncDatabase()`。
2.7 **路由守卫：** 带资源 id 的路由必须补项目归属 + 成员/权限校验，服务端前置，禁止仅靠前端隐藏入口；走既有中间件与 `hasPermission`，禁止硬编码角色码、禁止自拼第二套判定。
2.8 **守卫响应契约：** `authRequired` 已内建全局 project_id 守卫，带 `project_id` 的端点不要再叠加读守卫。守卫必须写响应——false 分支不写会挂住请求；守卫已写响应后调用方禁止再写（`ERR_HTTP_HEADERS_SENT`）。跨项目与不存在必须同形返回（`notFoundBody`）。
2.9 **迁移验收：** 每个域的迁移必须同时满足：repository/service 有回归测试；HTTP 路径、状态码、响应体不变；该域从 allowlist 移除；`npm run verify` 六项全绿。禁止只把 SQL 换位置、不补测试、不迁移调用方。

2.10 **前端架构（ADR-0003 强制）：Feature-based / Feature-Sliced Design，按业务能力纵向切分。**
- **生效与刚性：自本条写入起立即生效，并由机器门禁强制。** 对**新增文件**、**新拆文件**、**被改动文件中的新增代码**强制适用；存量违规只作迁移基线，**不豁免新代码**。门禁脚本 `scripts/check-frontend-architecture.mjs` 已纳入 `npm run verify`（棘轮 allowlist：`scripts/frontend-architecture-allowlist.json`，只减不增，新增违规 `exit 1` 阻断）；脚本覆盖不到的语义项（如重复实现公共能力的判定）仍由提交前 `/code-review` 兜底。
- 适用范围：`web/src/**` 全部前端代码；后端继续按 §2.3 分层，不套用本节的五层目录。
- 五层自上而下：`app/ → pages/ → widgets/ → features/ → entities/ → shared/`。只允许上层 import 下层，**禁止反向**、**禁止跨层跳跃**（如 `entities` import `pages`、`shared` import `features`）；禁止新增第六层或平行目录（如 `src/modules/`、`src/services/`）。
- 组织依据是**业务能力**，不是技术类型：禁止新建 `components/`、`hooks/`、`services/`、`utils/` 这类按技术归类的平铺目录；存量目录只作为迁移基线。
- 同层切片之间禁止直接互相 import，只能经对方 `index.ts`（public API，显式具名导出，禁止 `export *`）；切片内按段组织：`ui/`（展示）、`model/`（状态/hook/store）、`api/`（数据访问）、`lib/`（纯工具）、`config/`（常量/类型）。
- 切片名用 kebab-case，一个切片只对应**一个变更原因**。判定：`entities` 是名词（`case`、`defect`、`work-task`），`features` 是动词（`case-generation`、`mcp-manage`），`widgets` 是大块复合界面（`ai-task-list`、`artifact-panel`），`pages` 只装配。
- `shared/` 不得依赖任何上层业务；`shared/ui` 只放无业务语义的通用组件与设计令牌；`shared/lib` 只放纯工具；带业务语义的组件不得放进 `shared`。
- `shared/ui` 对外只经 `index.ts`：组件统一具名导出，消费方只能 `import { X } from '.../shared/ui'`，禁止默认导出、默认导入与深路径导入（`shared-ui-default-export` / `shared-ui-default-import` / `shared-ui-deep-import` 已由门禁阻断）。
- axios/接口调用只能出现在切片 `api/`，UI 不得直接拼接口 URL；服务端状态（轮询、重试、缓存、竞态守卫）必须封装在 `model/` 的 hook 或 store，禁止写进页面组件体。
- `pages/` 只做路由级组装与参数透传：禁止业务状态机、`setInterval` 轮询、直接 `http.*`。**新增/重写页面原则上 ≤300 行**；超过必须在提交说明写明拆分计划或不能拆的理由。
- **禁止清单（均可静态判定，评审与未来脚本按此逐项阻断）：**
  1. 反向 / 跨层跳跃 import（`entities`→`pages`、`shared`→`features`、`features`→`widgets` 等）。
  2. 同层跨切片深路径 import（`features/a` 直接 `import '../b/ui/x'`）；跨切片只能经对方 `index.ts`。
  3. `shared/**` 依赖业务层；`shared/ui` 出现业务语义组件。
  4. `pages/**` 或任意 `ui/**` 内 `import { http }` / 调用 `http.get|post|put|delete`；页面内联 `setInterval` / `setTimeout` 做轮询。
  5. 切片 `index.ts` 使用 `export *`。
  6. 新代码重复实现已有公共能力：错误文案提取（`response?.data?.error || message`）、`navigator.clipboard.writeText` 裸调用、结果/优先级/用例状态等标签映射常量，必须复用统一出处（`shared/lib/*` 或对应 `entities/*/config`），禁止在 `pages` / `features` 里再定义一份。
- 同一职责不得并存两套实现：新切片建立后，旧目录/旧文件必须删除或改为 public API 转发，禁止新旧各留一份。
- 迁移是纯结构搬移：不改接口、不改行为、不混入类型收敛；每域迁移后跑 `npm run verify`，并删除该域旧文件。存量目录按 [`docs/frontend-architecture.md`](docs/frontend-architecture.md) §7 逐域收敛。
- 提交前按 `/simplify` + `/code-review` 审查本节；违规不得合入。

2.11 **单一事实源与规模边界（防重复定义、防代码堆积，适用全项目）。**
- 适用范围：`web/src/**`、`server/src/**`、`scripts/**` 全部源码；不因目录类型（页面、组件、service、repository、route、adapter、schema、migration、script）而豁免。
- 同一组枚举/映射必须有唯一事实源：状态/优先级/结果标签、开放状态集合、权限码、错误码。前端放 `entities/*/config` 或 `shared/lib`，后端放对应 `services/*/labels` 或通用工具层；页面、组件、service 内禁止复制第二份。跨端共用枚举两端各留一份时，必须在两处互相标注同步点，禁止出现第三份。
- 权限码唯一事实源是 `server/src/rbac.ts` 的 `PERMISSIONS`（含内置角色授予与存量自定义角色回填）；前端只能经 `shared/lib/permissions.can()` 使用已登记码，禁止按角色码或 `role === 'admin'` 猜测业务权限。新增码必须同时登记等价旧码回填。
- 通用模式（错误文案提取、剪贴板、日期格式化、分页参数、权限判断）必须复用既有工具；同一实现出现 2 处以上且需要同步修改，即判重复定义，按重复定义阻断。
- 文件规模阈值按类型执行：页面 300 行、前端 feature 组件 400 行、service/repository 600 行、route 300 行、其他单文件 600 行；超过必须拆分或说明。存量只减不增，新增不得突破。
- 禁止循环依赖：前端 `web/src` 与后端 `services + repositories` 的 import 图必须无环；新增环阻断，存量环列入 `scripts/code-health-allowlist.json` 只减不增。
- `npm run check:code-health` 已在 `npm run verify` 中阻断环、重复模式、超限文件与 service 导出超限；未使用 import 已由 `npm run check:duplication` 阻断，未使用变量由 `npm run check:unused` 阻断（棘轮基线 `scripts/unused-vars-allowlist.json`）。
- 禁止 `common.ts`、`utils.ts`、`helpers.ts` 这类垃圾桶文件；工具按能力命名并落在对应层。
- 详细判定、已知重复基线清单与迁移顺序见 [`docs/code-health.md`](docs/code-health.md)。

2.12 **纵向切片与模块化单体（组织原则，前后端一体适用）。** 以业务能力/变更单元切分，禁止按技术类型横向铺目录；技术分层只存在于切片/模块内部。
- 前端按 FSD 落地 §2.10 五层：一个切片一个变更原因，跨切片只经对方 `index.ts`，页面只装配。
- 后端目标为模块化单体：按限界上下文划分业务模块，模块内 `routes → services(application) → domain → repositories → db`；模块外只经公开 service/contract 调用，禁止跨模块 import 内部仓储、拼 SQL 或读写他域表。
- 与 §2.3 的关系：依赖方向与 SQL 落点规则在模块内部原样适用；迁移期现有全局 `routes/services/repositories` 为存量基线，新域、新拆域按 `server/src/modules/<domain>/` 落地。
- DDD 定边界：先定聚合、不变量与统一语言，再定用例与事务边界；一个用例一个事务，聚合经 repository 持久化；跨聚合/跨模块用领域事件或显式编排，禁止跨模块大事务。
- 判定四问：谁拥有数据？谁改这条规则？事务边界在哪？能否独立测试与删除？任一不清不得新建模块/切片。
- 新文件、新拆文件、被改动文件中的新增代码立即适用；存量按域迁移，基线只减不增。详见 [`docs/architecture-migration-status.md`](docs/architecture-migration-status.md)。

## 3. 运行期与发布（唯一入口）

- 生产由新机 独立的生产 Windows 主机Windows 计划任务 `TestManager-MainServer` 托管，部署目录 `<部署目录>`，数据库为 MySQL。禁止手工 `npm start` 或另起 Node 进程；SQLite 部署环境也不得并行启动第二个进程，以免争抢数据库锁。
- 发布前备份当前 `server/dist`、`web/dist`，通过 SSH/SCP 暂存构建产物、远端本地同步，失败时恢复快照；禁止用 SMB `deploy-to-new.ps1` 发布（脱机缓存可能吞写入）。
- 生产只通过计划任务启停；禁止手工 `npm start` 或直接启动第二个 Node。代码发布后经 SSH 执行部署目录中的 `server/deploy/restart_main.ps1`，并验证 `http://<生产地址>:3001/health` 与关键 API/静态资源。计划任务每 10 分钟自愈**不会**加载新代码。
- 旧库 `server/data/tcm.db` 仅为 SQLite 路径说明；当前生产使用 MySQL，连接信息不可输出或写入提交。

## 4. 门禁

机器门禁（阻断；钩子版本化在 `.githooks`，新机器执行 `npm run hooks:install`）：

| 钩子 | 内容 |
|---|---|
| `pre-commit` | `scripts/scan-secrets.mjs` 扫描暂存区密钥/令牌/私钥 |
| `commit-msg` | `scripts/check-commit-msg.mjs` 校验首行非空且 ≤72 字符 |

人工门禁（提交前按序执行，对象是即将提交的最终 diff；任一步产生改动则两步重跑）：

1. `/simplify`：仅本次改动范围，行为不变。
2. `/code-review`：依据本文件审规范符合性与确定性缺陷。

降级：技能或环境不可用时，按 [playbook §19 自查清单](docs/agent-playbook.md) 全量人工自查，并在交付说明写「本次为人工自查，未经技能审查」。禁止静默跳过。

风险分级与交付说明模板见 playbook。最小要求：P0（鉴权/支付/迁移/破坏性 API/安全配置）人工确认 + 回滚方案；P1 说明兼容性与影响面；所有级别新增业务分支要留测试。

## 5. 反复踩过的坑

- **upsert 后禁用 `lastInsertRowid` 回查**：它是连接级「任意表最近一次 INSERT」，冲突更新路径必须按业务键 `SELECT`。
- 附件鉴权：`authRequired` 支持 `?token=`（`<img>` / `<video>` 无法带请求头）；删除执行记录要解绑附件文件。
- 表格勾选列必须显式 `columnWidth: 44`（`scroll.x` + `rowSelection`），否则被当弹性列均分。
- 表格视口高度用 `ResizeObserver` 实测，禁止 `calc(100vh - N)` 硬编码；virtual 表的表体是 `tbody-virtual`，没有 `.ant-table-body`。
- `ui-contract.css` 后载入、同权重必赢：覆盖要写到真实祖先层级 / `.ant-drawer-content.<class>`；`display` 生效会骗你以为整条规则生效，用 `getComputedStyle` 验。
- `web/src/api.ts` 响应拦截器对所有失败请求弹全局提示，被 `catch` 吞掉也会弹；需要静默时传 `suppressErrorToast`。
- 勾选框/开关与多行内容**首行顶对齐**，禁止垂直居中。
- 空态「全站统一放小球」的方向用户已撤回，不要自动重开。
- AI 回复与界面图标禁 emoji（图标用 antd 组件）。

## 6. 交互与交付底线

- 闭环：加载态、成功/失败反馈、结果可见且计数同步、明确收尾。刷新不得丢选中项、页签、滚动位置。
- **布局自解释**：解释信息优先由分组、层级、对齐、间距、控件形态承担。禁止副标题复述标题、灰色小字复述标签或 placeholder、卡片上加说明行复述内容。只允许有信息增量的提示：权限要求、破坏性后果、格式/校验约束、数据口径与时间范围、空态引导。
- 优先复用既有抽象（`services/`、`asyncDb`、设计令牌、既有组件与工具函数），禁止并存第二套做法。
- 边界必须覆盖：空态、加载、失败、禁用、无权限、重复提交、并发、超时。错误要可行动，禁止静默吞异常。
- 不能移除或替换既有交互而不声明；替代方案写进交付说明。
- 破坏性或外发动作（发布、删数据、推远端、改权限）先确认再执行；生产数据与发布必须人工确认。

## 7. 新增条款的门槛

新增规则前先问：**能否写成脚本、钩子或测试？** 能，就做机器门禁。不能，且满足「违反会炸」或「读代码推不出来」才写进本文件；否则写进 playbook 或直接不写。
本文件超过 200 行即视为失效信号：应合并或下沉到按需层，而不是继续追加。
