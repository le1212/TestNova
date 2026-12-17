/**
 * 接口定义驱动的用例生成任务（kind='api_case_generation'，requirement_id=0 既定约定）。
 * 生命周期复刻 extractionTasks 的 launchExtractionTask 模式（abort Map + 心跳 + stale 兜底）；
 * 生成走 apiCaseDesign.generateApiCases；导入落 api_cases 并写 definition_hash 进入既有同步链。
 */
import { asyncDb, now } from '../../../db.js';
import { AiError, getAiConfig } from '../../../ai/client.js';
import { generateApiCases, type ApiCaseContract } from '../../../ai/apiCaseDesign.js';
import { createNotification, notifyFailureHandler } from '../../notifications/public.js';
import { resolveActiveTemplate, templateFingerprint } from '../../cases/public.js';
import { definitionContentHash } from '../../../db/migrations/124-api-definition-sync.js';
import type { GeneratedCase } from '../../../ai/caseDesign.js';
import {
  countApiCasesByDefinition,
  findApiCaseName,
  findApiDefinitionContractForGeneration,
  findApiGenerationTaskById,
  findApiGenerationTaskByRequestKey,
  finishApiGenerationTask,
  insertApiGenerationTask,
  insertGeneratedApiCase,
  listApiCaseNamesByDefinition,
  listRecentApiGenerationTasks,
  listStaleApiGenerationTasks,
  type ApiCaseGenerationTaskRow,
} from '../repositories/generationTasks.js';
import {
  markExtractionTaskConsumedCoalesce,
  touchExtractionTask,
} from '../../tasks/index.js';

export type { ApiCaseGenerationTaskRow } from '../repositories/generationTasks.js';

export type ApiCaseGenerationStatus = 'running' | 'succeeded' | 'failed' | 'canceled';

export interface ApiCaseGenerationScope {
  origin: 'definition_detail';
  project_id: number;
  definition_id: number;
  definition_hash: string;
  contract: ApiCaseContract;
  options: { count?: number; style?: '简短' | '详细'; context?: string; template_id?: string };
}

const aborts = new Map<number, AbortController>();
const STALE_RUNNING_MS = 30 * 60_000;

function rowOf(id: number): Promise<ApiCaseGenerationTaskRow | undefined> {
  return findApiGenerationTaskById(id);
}

export function apiCaseGenerationScopeOf(row: ApiCaseGenerationTaskRow): ApiCaseGenerationScope | null {
  try {
    const parsed = JSON.parse(row.scope_json || 'null') as ApiCaseGenerationScope | null;
    if (!parsed || !parsed.contract) return null;
    return parsed;
  } catch {
    return null;
  }
}

function findByRequestKey(requestKey: string): Promise<ApiCaseGenerationTaskRow | undefined> {
  return findApiGenerationTaskByRequestKey(requestKey);
}

/** 仅 running 行可写终态，防取消/完成竞争覆盖（对齐 extractionTasks.finishRow）。 */
function finishRow(id: number, status: ApiCaseGenerationStatus, patch: { resultJson?: string; error?: string }): Promise<boolean> {
  return finishApiGenerationTask(id, status, {
    resultJson: patch.resultJson,
    error: patch.error,
    resultUpdatedAt: now(),
  });
}

/** 定义下已有用例预检（二段式第一段）：命中返回摘要，前端确认后 force 重发。 */
export async function precheckExistingDefinitionCases(projectId: number, definitionId: number): Promise<{ count: number; titles: string[] }> {
  const titles = await listApiCaseNamesByDefinition(projectId, definitionId, 5);
  return { count: await countApiCasesByDefinition(projectId, definitionId), titles };
}

/** 创建任务（幂等：requestKey 已存在则回查返回）；definition 必须存在且 active 且归属项目。 */
export async function createApiCaseGenerationTask(input: {
  projectId: number;
  userId: number | null;
  definitionId: number;
  options: { count?: number; style?: '简短' | '详细'; context?: string; template_id?: string };
  requestKey?: string | null;
}): Promise<ApiCaseGenerationTaskRow> {
  const definition = await findApiDefinitionContractForGeneration(input.definitionId);
  if (!definition || definition.project_id !== input.projectId) throw new AiError('接口定义不存在或无权访问');
  if (definition.status !== 'active') throw new AiError('接口定义已删除，无法生成用例');
  if (input.requestKey) {
    const existing = await findByRequestKey(`${input.projectId}:${input.userId ?? 0}:${input.requestKey}`);
    if (existing) return existing;
  }
  const definitionHash = definitionContentHash(definition as any);
  const scope: ApiCaseGenerationScope = {
    origin: 'definition_detail',
    project_id: input.projectId,
    definition_id: definition.id,
    definition_hash: definitionHash,
    contract: {
      id: definition.id, name: definition.name, method: definition.method, path: definition.path,
      headers: definition.headers as string, body: definition.body as string, body_type: definition.body_type as string,
      response_definition: definition.response_definition as string, description: definition.description as string,
    },
    options: input.options,
  };
  const created = now();
  const model = getAiConfig().model;
  // prompt_version 含模板指纹：模板变更后恢复对比不等，任务按失败收敛重发
  let promptVersion = 'api-case-generation-v1';
  const template = resolveActiveTemplate(input.options.template_id);
  if (template) promptVersion += `.tpl.${templateFingerprint(template)}`;
  const scopedRequestKey = input.requestKey ? `${input.projectId}:${input.userId ?? 0}:${input.requestKey}` : null;
  let taskId: number;
  try {
    taskId = await insertApiGenerationTask({
      projectId: input.projectId,
      userId: input.userId,
      scopeJson: JSON.stringify(scope),
      progressJson: JSON.stringify({ done: 0, total: 0, cases: 0 }),
      createdAt: created,
      requestKey: scopedRequestKey,
      model,
      promptVersion,
    });
  } catch (error: unknown) {
    const concurrent = scopedRequestKey ? await findByRequestKey(scopedRequestKey) : undefined;
    if (concurrent) return concurrent;
    throw error;
  }
  const row = (await rowOf(taskId))!;
  launchApiCaseGenerationTask(row, scope);
  return row;
}

function launchApiCaseGenerationTask(row: ApiCaseGenerationTaskRow, scope: ApiCaseGenerationScope): void {
  const ctrl = new AbortController();
  aborts.set(row.id, ctrl);
  const heartbeat = setInterval(() => {
    void touchExtractionTask(row.id, now());
  }, 60_000);
  void execute(row, scope, ctrl)
    .catch(async (error: unknown) => {
      if (ctrl.signal.aborted) {
        await finishRow(row.id, 'canceled', { error: '任务已取消' });
        notify(row, 'canceled');
        return;
      }
      await finishRow(row.id, 'failed', { error: error instanceof Error ? error.message : String(error) });
      notify(row, 'failed', error instanceof Error ? error.message : String(error));
    })
    .finally(() => {
      clearInterval(heartbeat);
      aborts.delete(row.id);
    });
}

async function execute(row: ApiCaseGenerationTaskRow, scope: ApiCaseGenerationScope, ctrl: AbortController): Promise<void> {
  const result = await generateApiCases(scope.contract, {
    count: scope.options.count,
    style: scope.options.style,
    context: scope.options.context,
    template_id: scope.options.template_id,
    signal: ctrl.signal,
  });
  const finished = await finishRow(row.id, 'succeeded', { resultJson: JSON.stringify({ cases: result.cases, model: result.model, prompt_version: result.prompt_version }) });
  if (finished) notify(row, 'succeeded', undefined, result.cases.length);
}

/** 读取任务（stale 兜底：running 超 30 分钟无心跳按失败收敛，进程重启丢句柄的恢复路径）。 */
export async function getApiCaseGenerationTask(id: number, userId: number | null, isAdmin: boolean): Promise<ApiCaseGenerationTaskRow> {
  const stale = await listStaleApiGenerationTasks(`-${STALE_RUNNING_MS / 60_000} minutes`);
  for (const item of stale) {
    await finishRow(item.id, 'failed', { error: '任务长时间无心跳，已按失败收敛（可能因服务重启中断）' });
  }
  const row = await rowOf(id);
  if (!row) throw new AiError('任务不存在');
  if (row.created_by_user_id !== userId && !isAdmin) throw new AiError('仅任务创建者或管理员可以查看该任务');
  return row;
}

export async function cancelApiCaseGenerationTask(id: number, userId: number | null, isAdmin: boolean): Promise<ApiCaseGenerationTaskRow> {
  const row = await getApiCaseGenerationTask(id, userId, isAdmin);
  if (row.status !== 'running') return row;
  const ctrl = aborts.get(id);
  if (ctrl) ctrl.abort();
  return (await rowOf(id))!;
}

export async function latestApiCaseGenerationTask(projectId: number, userId: number | null, isAdmin: boolean, definitionId: number | null): Promise<ApiCaseGenerationTaskRow | null> {
  const rows = await listRecentApiGenerationTasks(projectId, 10);
  for (const row of rows) {
    if (row.created_by_user_id !== userId && !isAdmin) continue;
    if (definitionId != null) {
      const scope = apiCaseGenerationScopeOf(row);
      if (scope?.definition_id !== definitionId) continue;
    }
    return row;
  }
  return null;
}

/** 消费导入：AI 用例落 api_cases，写 definition_id + definition_hash 进入既有待同步链；导入后任务标记 consumed。 */
export async function consumeApiCaseGenerationTask(id: number, userId: number | null, isAdmin: boolean, caseIds: number[] | null): Promise<{ imported: number }> {
  const row = await getApiCaseGenerationTask(id, userId, isAdmin);
  if (row.consumed_at) throw new AiError('任务结果已导入过，请勿重复导入');
  if (row.status !== 'succeeded') throw new AiError('任务尚未成功完成，无结果可导入');
  const scope = apiCaseGenerationScopeOf(row);
  if (!scope) throw new AiError('任务范围解析失败，无法导入');
  const result = JSON.parse(row.result_json || '{}') as { cases?: GeneratedCase[] };
  const all = result.cases || [];
  const selected = caseIds ? all.filter((_, index) => caseIds.includes(index)) : all;
  if (!selected.length) throw new AiError('没有勾选任何可导入的用例');
  const definitionHash = definitionContentHash(scope.contract);
  let imported = 0;
  await asyncDb.tx(async (tx) => {
    for (const item of selected) {
      const title = String(item.title || '').trim();
      if (!title) continue;
      let caseName = title;
      let seq = 2;
      while (await findApiCaseName(scope.project_id, caseName, tx)) {
        caseName = `${title} (${seq++})`;
      }
      // 请求要素继承定义契约（对齐 spawn-case）：headers/body 用定义原值，description 只承载溯源与
      // 用例说明——precondition 是执行前置文案，写进 body 会被调试器直接当请求体发出
      await insertGeneratedApiCase({
        projectId: scope.project_id,
        name: caseName,
        method: String(scope.contract.method || 'GET').toUpperCase(),
        url: scope.contract.path,
        headers: scope.contract.headers || '[]',
        body: scope.contract.body || '',
        bodyType: scope.contract.body_type || 'none',
        description: `AI 从接口定义生成${row.id ? `（任务 #${row.id}）` : ''}：${title}${item.precondition ? `。前置：${item.precondition.split('\n').join('；')}` : ''}`,
        definitionId: scope.definition_id,
        definitionHash,
      }, tx);
      imported += 1;
    }
    await markExtractionTaskConsumedCoalesce(id, now(), tx);
  });
  return { imported };
}

function notify(row: ApiCaseGenerationTaskRow, status: ApiCaseGenerationStatus, error?: string, caseCount?: number): void {
  if (!row.created_by_user_id) return;
  const scope = apiCaseGenerationScopeOf(row);
  const title = status === 'succeeded' ? `接口用例生成完成：${scope?.contract.name ?? '接口'}`
    : status === 'canceled' ? `接口用例生成已取消：${scope?.contract.name ?? '接口'}`
      : `接口用例生成失败：${scope?.contract.name ?? '接口'}`;
  const content = status === 'succeeded'
    ? `共 ${caseCount ?? 0} 条，点击确认导入到接口用例列表。`
    : status === 'canceled' ? '任务已取消。' : `失败原因：${String(error || '').slice(0, 200)}`;
  void createNotification({
    userId: row.created_by_user_id,
    projectId: row.project_id,
    type: 'api_case_generation',
    title,
    content,
    caseTaskId: row.id,
  }).catch(notifyFailureHandler('接口用例生成通知'));
}

/** 服务重启后的 stale 收敛（index.ts 启动时调用一次）。 */
export async function recoverStaleApiCaseGenerationTasks(): Promise<number> {
  const stale = await listStaleApiGenerationTasks(`-${STALE_RUNNING_MS / 60_000} minutes`);
  let count = 0;
  for (const item of stale) {
    if (await finishRow(item.id, 'failed', { error: '服务重启导致任务中断' })) count += 1;
  }
  return count;
}
