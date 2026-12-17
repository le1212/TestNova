/**
 * 开放 API 域应用服务（对标 MeterSphere 开放平台凭据与 CI 触发）：
 * - 密钥形态 `tcm_` + 32 hex；sha256 哈希落库（key_hash UNIQUE），明文只在创建响应回显一次；
 * - verify 用 hash 比对：吊销（revoked_at）即失效，命中刷新 last_used_at；
 * - 一期 scopes=项目级全量（'["full"]'），细分 scope 留后续；key 归属唯一项目，跨项目访问天然隔离；
 * - 场景列表 / 触发执行 / 查询运行承接自 routes/openapi.ts，数据访问全部下沉到 repositories/openapi.ts。
 * 密钥安全：key 不进日志（路由层不打印 header）；错误响应不含 key 片段。
 */
import { createHash, randomBytes } from 'node:crypto';
import { asyncDb, now } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { ApiError } from '../../../errors.js';
import {
  enqueueScenarioRun,
  findLaunchEnvironment,
  findLatestScenarioRevision,
  insertScenarioRun,
  insertScenarioRunItemFromScenario,
  settleRejectedScenarioRun,
} from '../../automation/index.js';
import { logAudit } from '../../platform/public.js';
import * as openApiRepository from '../repositories/openapi.js';

/** 密钥行类型保留在原模块导出，兼容既有引用；定义与映射在 repository。 */
export type ApiKeyRow = openApiRepository.ApiKeyRow;

/** API Key 鉴权上下文：key 归属唯一项目，跨项目访问由 repository 条件天然隔离。 */
export interface ApiKeyContext {
  keyId: number;
  projectId: number;
}

function hashKey(key: string): string {
  return createHash('sha256').update(String(key || ''), 'utf8').digest('hex');
}

function apiError(status: number, code: string, message: string, extra?: Record<string, unknown>): never {
  throw new ApiError(status, message, { error: code, message, ...extra });
}

/** 生成新 key：明文只在此返回一次，落库仅哈希+前缀。 */
export async function createApiKey(
  projectId: number,
  name: string,
  userId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; key: string; prefix: string; name: string; created_at: string }> {
  const trimmed = String(name || '').trim();
  if (!trimmed) throw new Error('密钥名称必填');
  if (trimmed.length > 100) throw new Error('密钥名称过长（最多 100 字符）');
  const key = `tcm_${randomBytes(16).toString('hex')}`;
  const prefix = key.slice(0, 12);
  const id = await openApiRepository.insertApiKey(
    { projectId, name: trimmed, keyHash: hashKey(key), keyPrefix: prefix, createdByUserId: userId },
    database,
  );
  const row = await openApiRepository.findApiKeyCreatedAt(id, database);
  return { id, key, prefix, name: trimmed, created_at: row?.created_at ?? '' };
}

/** 校验 key：命中且未吊销返回项目归属；不命中/已吊销返回 null。命中时刷新 last_used_at。 */
export async function verifyApiKey(key: string, database: AsyncQueryable = asyncDb): Promise<ApiKeyContext | null> {
  const trimmed = String(key || '').trim();
  if (!trimmed.startsWith('tcm_')) return null;
  const row = await openApiRepository.findApiKeyByHash(hashKey(trimmed), database);
  if (!row || row.revoked_at) return null;
  await openApiRepository.touchApiKeyLastUsed(row.id, now(), database);
  return { projectId: Number(row.project_id), keyId: Number(row.id) };
}

/** 吊销：幂等（已吊销返回 ok），返回是否命中。 */
export async function revokeApiKey(projectId: number, keyId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return await openApiRepository.revokeApiKey(projectId, keyId, now(), database) > 0;
}

/** 项目下的 key 列表（管理端展示，永不返回哈希）。 */
export async function listApiKeys(projectId: number, database: AsyncQueryable = asyncDb): Promise<openApiRepository.ApiKeySummaryRow[]> {
  return openApiRepository.listApiKeySummaries(projectId, database);
}

/** 列出 key 所属项目的活跃场景；供流水线脚本发现可触发目标。 */
export async function listScenarios(
  context: ApiKeyContext,
): Promise<{ total: number; scenarios: openApiRepository.OpenApiScenarioRow[] }> {
  const rows = await openApiRepository.listActiveScenarios(context.projectId);
  return { total: rows.length, scenarios: rows };
}

/**
 * 触发单场景执行：落库 + 入队在事务内完成，返回 202 响应体。
 * 复用站内 POST /runs 的落库+入队口径：最新修订快照 + 项目默认环境 + continue_on_failure 默认 1。
 */
export async function triggerScenarioRun(
  context: ApiKeyContext,
  scenarioId: number,
): Promise<{ run_id: number; scenario_id: number; status: 'queued'; environment: string }> {
  const scenario = await openApiRepository.findActiveScenarioInProject(scenarioId, context.projectId);
  if (!scenario) apiError(404, 'scenario_not_found', '场景不存在或不属于当前 API Key 的项目');

  const environment = await findLaunchEnvironment(context.projectId, '');
  if (!environment) apiError(400, 'no_environment', '项目未配置自动化环境（基础地址），请先在环境管理中配置');

  const revision = await findLatestScenarioRevision(scenarioId);
  if (!revision?.source?.trim()) apiError(400, 'no_scenario_content', '场景暂无可运行的内容');

  const runId = await asyncDb.tx(async (tx) => {
    const id = await insertScenarioRun(
      {
        projectId: context.projectId,
        triggerType: 'single',
        continueOnFailure: 1,
        environmentName: environment.name,
        totalCount: 1,
        createdByUserId: null,
      },
      tx,
    );
    await insertScenarioRunItemFromScenario(
      { runId: id, scenarioId, revisionId: revision.id, sourceSnapshot: revision.source },
      tx,
    );
    return id;
  });

  const enqueued = enqueueScenarioRun(runId);
  if (enqueued === 'rejected') {
    // 失败补偿：拒绝结果不得遗留假 queued 孤儿——立即把刚落库的运行收敛为失败终态再回 409。
    await settleRejectedScenarioRun(runId, '自动化运行排队超出上限，已取消，可重新触发');
    apiError(409, 'automation_queue_full', '自动化运行排队已满，请稍后重试', { run_id: runId });
  }
  // trigger_type 落 'single'（表 CHECK 枚举仅 single/batch）；开放 API 来源由审计事件区分
  logAudit(`apikey:${context.keyId}`, 'openapi_scenario_run', `automation_run:${runId}`, `场景 ${scenarioId} 由开放 API 触发`);
  return { run_id: runId, scenario_id: scenarioId, status: 'queued', environment: environment.name };
}

/** 查询运行状态与结果：状态/结果/计数 + 场景项，不带日志大字段。 */
export async function getRun(
  context: ApiKeyContext,
  runId: number,
): Promise<Record<string, unknown> & { items: openApiRepository.ScenarioRunItemRow[] }> {
  const run = await openApiRepository.findRunInProject(runId, context.projectId);
  if (!run) apiError(404, 'run_not_found', '执行记录不存在或不属于当前 API Key 的项目');
  const detail = await openApiRepository.findScenarioRunDetail(runId);
  const items = await openApiRepository.listScenarioRunItems(runId);
  return { ...(detail || {}), items };
}
