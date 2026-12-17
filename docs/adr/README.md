# Architecture Decision Records（架构决策记录）

本目录存放重大技术决策（见 `docs/agent-playbook.md` §12.3）：方案选型、接口变更、数据迁移、破坏性变更。

## 何时必须写 ADR

- 引入或替换技术/依赖（框架、驱动、外部服务）
- 破坏性 API 变更、数据迁移策略
- 影响多个模块的架构调整（如数据访问层切换）
- 曾被否决但可能被重新提出的方案（记录「为什么不这么做」）

小范围实现细节、局部重构不需要 ADR。

## 命名与格式

- 文件名：`NNNN-<kebab-slug>.md`，四位递增编号，例如 `0001-async-db-layer.md`
- 复制 [0000-template.md](0000-template.md) 作为起点
- 一个决策一个文件；决策被推翻时**新增**一份 ADR 并在旧文件标注 `Superseded by NNNN`，不删改原文

## 无需 ADR 的替代：commit body

确实不值得单独立文件的决策，至少在 commit body 用 `Decision:` 段落写清「选了什么、为什么、放弃了什么」。

## 索引

| 编号 | 标题 | 状态 |
|---|---|---|
| 0001 | 数据访问层异步化（SQLite 同步驱动 → asyncDb 抽象） | 见文件 |
| 0002 | 服务端分层架构（routes → services → repositories → db） | Accepted |
| 0003 | 前端分层架构（Feature-Sliced Design） | Accepted |
| 0004 | 后端模块化单体（modules 纵向切片 + DDD 定边界） | Accepted |

> 新增 ADR 后请在此表补一行。
