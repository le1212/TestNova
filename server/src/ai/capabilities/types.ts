/**
 * AI 能力定义：把散落在各路由里的「提示词 + 模型调用 + 缓存 + 权限 + 审计」收敛成声明式注册项。
 * 能力本身只关心业务输入输出；项目解析、成员校验、超时、错误映射、审计由统一 runner 负责。
 */
import type { AsyncQueryable } from '../../db/async.js';
import type { JsonObject, JsonSchema } from '../types.js';

export interface CapabilityContext {
  /** 由 resolveProjectId 解析后保证有效。 */
  projectId: number;
  userKey: number;
  userName?: string;
  userRole?: string;
  database: AsyncQueryable;
  payload: JsonObject;
  signal?: AbortSignal;
  /** 服务端内部调用：跳过项目成员与资源级权限校验（HTTP 入口永不设置）。 */
  internal?: boolean;
  /** 审计回调由入口注入，runner 不直接依赖全局数据库与审计表。 */
  audit?: (action: string, detail: string, projectId: number) => void;
}

/** runner 解析后传给能力的上下文：项目与取消信号一定存在。 */
export interface ResolvedCapabilityContext extends CapabilityContext {
  projectId: number;
  signal: AbortSignal;
}

export interface CapabilityResult {
  data: unknown;
  cached?: boolean;
  meta?: JsonObject;
}

/** 后台任务型能力的操作集：创建后立即返回任务 ID，执行在后台完成。 */
export interface AiJobHandlers {
  create: (ctx: ResolvedCapabilityContext) => Promise<CapabilityResult>;
  read: (ctx: ResolvedCapabilityContext) => Promise<CapabilityResult>;
  cancel?: (ctx: ResolvedCapabilityContext) => Promise<CapabilityResult>;
  consume?: (ctx: ResolvedCapabilityContext) => Promise<CapabilityResult>;
  /** 按业务键读取最近一次任务（工作台打开时恢复现场）。 */
  latest?: (ctx: ResolvedCapabilityContext) => Promise<CapabilityResult>;
}

export interface AiCapabilityDefinition {
  id: string;
  /** 面向用户的中文名称。 */
  label: string;
  description: string;
  inputSchema: JsonSchema;
  /** 从输入解析资源所属项目；未提供时读取 input.project_id。资源不存在应抛 CapabilityError。 */
  resolveProjectId?: (input: JsonObject, database: AsyncQueryable) => number | null | Promise<number | null>;
  /** 项目成员之外的资源级权限校验（如 bug.read）。 */
  authorize?: (ctx: ResolvedCapabilityContext) => void | Promise<void>;
  /** 读取已有结果（缓存 / 最近一次）；没有该能力时 read 接口返回 405。 */
  read?: (ctx: ResolvedCapabilityContext) => Promise<CapabilityResult>;
  /** 同步能力：run 必填；后台任务能力使用 job，run 不填。 */
  run?: (ctx: ResolvedCapabilityContext) => Promise<CapabilityResult>;
  /** 后台任务能力：create/read 必填，cancel/consume/latest 可选。 */
  job?: AiJobHandlers;
  /** 默认 120 秒；超时由 runner 统一终止并映射为 504。 */
  timeoutMs?: number;
  /** 审计动作名；默认 ai_capability_run。 */
  auditAction?: string;
}
