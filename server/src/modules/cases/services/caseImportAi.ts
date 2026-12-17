/**
 * AI 生成用例导入服务：POST /cases/import-ai 与 MCP import_generated_cases 共用。
 *
 * 保持既有导入语义不变：生成任务溯源校验与消费、逐条自动归属（显式→同点沿用→AI 提名→端名对齐→未分类）、
 * 测试点追溯关联、涉及端继承、编号生成、导入与任务消费同事务。权限与项目守卫由调用方负责。
 */
import { now } from '../../../db.js';
import type { AsyncDatabase } from '../../../db/async.js';
import { splitSteps, splitTags, mapPriority } from './caseImport.js';
import { formatNumberedList } from '../../../lib/caseText.js';
import { normalizeExpectedForImport } from '../../../ai/caseExpectation.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { assignGeneratedCaseIdentifier } from './caseIdentifier.js';
import { replaceCaseEndpoints } from './caseEndpoints.js';
import { isSystemAdminAsync } from '../../../rbac.js';
import {
  findSiblingModule,
  insertAiCase,
  insertCaseTestPointLink,
  listGenerationTasks,
  listProjectEndpointIds,
  listRequirementPointEndpoints,
  listTestPointRefs,
  listValidScenarioIds,
} from '../repositories/caseImportAi.js';
import { markExtractionTaskConsumedCoalesce } from '../../tasks/index.js';
import { listImportEndpointRows } from '../repositories/caseImport.js';
import { listProjectModuleBriefRows } from '../../modtree/public.js';

export class CaseImportError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '用例导入失败'));
    this.name = 'CaseImportError';
  }
}

export interface AiCaseImportActor {
  id?: number;
  username?: string;
  display_name?: string;
  role?: string;
}

export interface AiCaseImportResult {
  inserted: number;
  modules: { explicit: number; sibling: number; ai: number; endpoint: number; unclassified: number };
  endpoints: { ai: number; inherited: number; none: number };
  generation_linked: number;
  test_points_linked: number;
  scenarios_linked: number;
}

/** 导入 AI 生成的用例；返回与原接口一致的统计负载。 */
export async function importAiCases(database: AsyncDatabase, input: any, actor: AiCaseImportActor): Promise<AiCaseImportResult> {
  const { project_id, module_id, endpoint_ids, cases } = input || {};
  if (!Array.isArray(cases) || !cases.length) {
    throw new CaseImportError(400, { error: '没有可导入的用例' });
  }
  const projectId = Number(project_id);
  // 生成溯源：用例可携带各自的任务 id（跨任务补生成后混合导入），也兼容整批只传一个任务 id。
  // 任务必须属于当前项目且由当前用户创建（管理员除外），避免把别人/别的项目的任务写进溯源。
  const bodyTaskId = Number(input?.generation_task_id) || 0;
  const taskIds = [...new Set([
    bodyTaskId,
    ...cases.map((item: any) => Number(item?.generation_task_id) || 0),
  ].filter((id) => Number.isInteger(id) && id > 0))];
  const taskProvenance = new Map<number, { model: string | null; promptVersion: string | null; generatedAt: string | null }>();
  const taskScopePoints = new Map<number, any[]>();
  if (taskIds.length) {
    const rows = await listGenerationTasks(taskIds, database);
    const byId = new Map(rows.map((row) => [Number(row.id), row]));
    const alreadyConsumed = taskIds.filter((id) => Boolean(byId.get(id)?.consumed_at));
    if (alreadyConsumed.length) {
      throw new CaseImportError(400, { error: `生成任务 ${alreadyConsumed.map((id) => `#${id}`).join('、')} 已导入过，请刷新后重试` });
    }
    const adminImport = await isSystemAdminAsync(actor.id ?? 0);
    const invalid = taskIds.filter((id) => {
      const row = byId.get(id);
      if (!row) return true;
      if (Number(row.project_id) !== projectId || row.status !== 'succeeded') return true;
      return row.created_by_user_id !== (actor.id ?? -1) && !adminImport;
    });
    if (invalid.length) {
      throw new CaseImportError(400, { error: `生成任务 ${invalid.map((id) => `#${id}`).join('、')} 无效或无权导入，请刷新后重试` });
    }
    for (const [id, row] of byId) {
      taskProvenance.set(id, {
        model: row.model || null,
        promptVersion: row.prompt_version || null,
        generatedAt: row.finished_at || null,
      });
      try {
        const scope = JSON.parse(row.scope_json || 'null');
        if (Array.isArray(scope?.points)) taskScopePoints.set(id, scope.points);
      } catch {
        // 坏 JSON 只影响测试点追溯降级，不影响用例导入
      }
    }
  }
  let generationLinked = 0;
  // 涉及端归属校验：只接受同项目端，防止跨项目外键
  const knownEndpointIds = new Set(await listProjectEndpointIds(projectId, database));
  const paramEndpointIds: number[] = Array.isArray(endpoint_ids)
    ? [...new Set<number>(endpoint_ids.map(Number).filter(Boolean))].filter((id: number) => knownEndpointIds.has(id))
    : [];
  // 模块索引：一级模块名→id（端名对齐层用）+ 全量模块 id 集（AI 提名层的归属校验用）
  const moduleRows = await listProjectModuleBriefRows(projectId, database);
  const projectModuleIds = new Set(moduleRows.map((m) => Number(m.id)));
  const firstLevelByName = new Map<string, number>(
    moduleRows.filter((m) => m.parent_id == null).map((m) => [String(m.name).toLowerCase(), Number(m.id)] as [string, number])
  );
  const moduleByEndpointId = new Map<number, number>();
  for (const row of await listImportEndpointRows(projectId, database)) {
    const moduleId = firstLevelByName.get(String(row.name).toLowerCase());
    if (moduleId) moduleByEndpointId.set(Number(row.id), moduleId);
  }
  // 显式指定模块：调用方明确选择（如 AI 面板），全局生效且优先级最高
  const explicitModuleId = module_id ? Number(module_id) : null;

  // 需求点预取：同项目归属校验 + 点级端继承；「同点沿用」取该点已有关联用例的多数模块（延续人工归类）
  const distinctPointIds = [...new Set(cases.map((c: any) => Number(c?.requirement_point_id)).filter(Boolean))];
  // 业务场景 E2E 关联校验：场景必须属于当前项目，防跨项目/无效外键
  const distinctScenarioIds = [...new Set(cases.map((c: any) => Number(c?.scenario_id)).filter((id: number) => Number.isInteger(id) && id > 0))];
  const validScenarioIds = new Set<number>();
  if (distinctScenarioIds.length) {
    for (const id of await listValidScenarioIds(distinctScenarioIds, projectId, database)) validScenarioIds.add(Number(id));
  }
  const pointEndpointById = new Map<number, number | null>();
  const siblingModuleByPoint = new Map<number, number>();
  // 用户覆写层（对标 MeterSphere 同步用例时人工选模块）：复核界面改过模块的用例，
  // 覆写优先级最高且带动同测试点的未覆写用例（同点用例保持同模块的既有语义）。
  // 覆写值仍走 projectModuleIds 归属校验（跨项目/已删模块自动忽略，落回原推导链）。
  // 用户覆写收集：两段式。先收「显式 test_point_id 直指」的覆写；仅带 test_point_index 的
  // 用例在主循环回查出 testPointId 后补登记（见下方 overridePendingByCase）。
  const moduleOverrideByPoint = new Map<number, number>();
  const overridePendingByCase = new Map<any, number>();
  // 同点多条覆写指向不同模块时冲突：首个覆写保持权威（带动同点），后续冲突条目
  // 丢弃覆写落回自身推导链——覆写意图不会被静默吞掉成「跟随别人」，统计可见。
  const overrideConflicts: string[] = [];
  const overrideByCase = new Map<any, number>();
  for (const item of cases) {
    const overrideId = Number((item as { module_override_id?: number | null }).module_override_id) || 0;
    if (!overrideId || !projectModuleIds.has(overrideId)) continue;
    const directPointId = Number(item.test_point_id) || 0;
    if (directPointId) {
      const existing = moduleOverrideByPoint.get(directPointId);
      if (existing !== undefined && existing !== overrideId) {
        overrideConflicts.push(String((item as { title?: string }).title || '未命名'));
        continue;
      }
      moduleOverrideByPoint.set(directPointId, overrideId);
      overrideByCase.set(item, overrideId);
    } else {
      overridePendingByCase.set(item, overrideId);
    }
  }
  if (distinctPointIds.length) {
    const pointRows = await listRequirementPointEndpoints(distinctPointIds, projectId, database);
    for (const row of pointRows) {
      pointEndpointById.set(Number(row.id), row.endpoint_id && knownEndpointIds.has(Number(row.endpoint_id)) ? Number(row.endpoint_id) : null);
    }
    if (!explicitModuleId) {
      for (const pointId of distinctPointIds) {
        const moduleId = await findSiblingModule(pointId, database);
        if (moduleId !== null) siblingModuleByPoint.set(pointId, moduleId);
      }
    }
  }

  // 测试点追溯：优先用用例携带的 test_point_id，缺失时按生成任务范围里的 test_point_index 回查。
  // 只接受同项目测试点；用例归属需求点与测试点归属冲突时不建立关联，避免把追溯链挂错。
  const scopeTestPointIds = [...taskScopePoints.values()]
    .flatMap((points) => points.map((point) => Number(point?.test_point_id)))
    .filter((id) => Number.isInteger(id) && id > 0);
  const rawTestPointIds = [...new Set([
    ...cases.map((item: any) => Number(item?.test_point_id)),
    ...scopeTestPointIds,
  ].filter((id) => Number.isInteger(id) && id > 0))];
  const testPointRefById = new Map<number, { requirementPointId: number | null; projectId: number }>();
  if (rawTestPointIds.length) {
    for (const row of await listTestPointRefs(rawTestPointIds, database)) {
      testPointRefById.set(Number(row.id), {
        requirementPointId: row.requirement_point_id == null ? null : Number(row.requirement_point_id),
        projectId: Number(row.project_id),
      });
    }
  }

  // 逐条自动归属统计，随响应返回给前端展示口径
  const moduleStats = { explicit: 0, override: 0, sibling: 0, ai: 0, endpoint: 0, unclassified: 0 };
  const endpointStats = { ai: 0, inherited: 0, none: 0 };
  let inserted = 0;
  let testPointsLinked = 0;
  let scenariosLinked = 0;
  await database.tx(async (tx) => {
    for (const c of cases) {
      if (!c.title) continue;
      const rawTaskId = Number(c.generation_task_id) || bodyTaskId || 0;
      // 归属校验：需求点必须存在于同项目，防跨项目/无效外键
      let requirementPointId: number | null = null;
      if (c.requirement_point_id) {
        const valid = pointEndpointById.has(Number(c.requirement_point_id));
        requirementPointId = valid ? Number(c.requirement_point_id) : null;
      }
      // 测试点追溯：直接引用优先，缺失时按生成任务的 scope.points[test_point_index] 回查；
      // 需求点归属冲突（用例挂 A 点、测试点属于 B 点）时不关联，防止追溯链错位。
      let testPointId: number | null = null;
      const citedTestPointId = Number(c.test_point_id) || 0;
      const directRef = citedTestPointId ? testPointRefById.get(citedTestPointId) : undefined;
      if (directRef && directRef.projectId === projectId) testPointId = citedTestPointId;
      if (!testPointId) {
        const scopePoints = taskScopePoints.get(rawTaskId) || [];
        const index = Number(c.test_point_index);
        const scopePoint = Number.isInteger(index) && index >= 0 ? scopePoints[index] : null;
        const scopeTestPointId = Number(scopePoint?.test_point_id) || 0;
        if (scopeTestPointId && testPointRefById.get(scopeTestPointId)?.projectId === projectId) testPointId = scopeTestPointId;
      }
      if (testPointId) {
        const ref = testPointRefById.get(testPointId);
        if (requirementPointId && ref?.requirementPointId && ref.requirementPointId !== requirementPointId) testPointId = null;
      }
      // 仅带 test_point_index 的覆写：回查出 testPointId 后补登记，供同点带动与本条判定
      if (overridePendingByCase.size) {
        const pendingOverride = overridePendingByCase.get(c);
        // 冲突条目（不在 overrideByCase）不登记覆写：testPointId 已被首条占用，本条自然走原链
        if (pendingOverride && testPointId && overrideByCase.has(c)) moduleOverrideByPoint.set(testPointId, pendingOverride);
      }
      // 涉及端推导：参数端（文档端/AI 面板显式选择）与点级端优先；两者都为空时才用 AI 提名（内容驱动）
      const nominatedEndpointIds: number[] = (Array.isArray(c.endpoint_ids) ? c.endpoint_ids : [])
        .map(Number)
        .filter((id: number) => knownEndpointIds.has(id));
      const inheritedEndpointIds: number[] = [
        ...new Set<number>([
          ...(requirementPointId ? [pointEndpointById.get(requirementPointId)!].filter((id): id is number => Boolean(id)) : []),
          ...paramEndpointIds,
        ]),
      ];
      const effectiveEndpointIds: number[] = inheritedEndpointIds.length ? inheritedEndpointIds : nominatedEndpointIds;
      if (inheritedEndpointIds.length) endpointStats.inherited++;
      else if (nominatedEndpointIds.length) endpointStats.ai++;
      else endpointStats.none++;
      // 模块推导优先级：整批显式 module_id > 用户逐条覆写（module_override_id，带动同点）> 同点沿用 > 端名对齐（歧义不硬猜）> 未分类。API 调用方传顶层 module_id 时逐条覆写不生效。
      let resolvedModuleId: number | null;
      if (explicitModuleId) {
        resolvedModuleId = explicitModuleId;
        moduleStats.explicit++;
      } else {
        // 用户覆写（本条或同点任一条覆写过）> 同点沿用 > AI 提名 > 端名对齐
        const overridePointId = Number(c.test_point_id) || 0;
        const overridden = (overridePointId && moduleOverrideByPoint.get(overridePointId)) || null;
        const sibling = requirementPointId != null ? siblingModuleByPoint.get(requirementPointId) : undefined;
        // AI 提名（生成时已按项目清单受控校验）：导入时再校验一次归属，防跨项目或已删模块
        const nominated = Number(c.module_id) || 0;
        const nominatedModuleId = nominated && projectModuleIds.has(nominated) ? nominated : null;
        if (overridden) {
          resolvedModuleId = overridden;
          moduleStats.override = (moduleStats.override || 0) + 1;
        } else if (sibling) {
          resolvedModuleId = sibling;
          moduleStats.sibling++;
        } else if (nominatedModuleId) {
          resolvedModuleId = nominatedModuleId;
          moduleStats.ai++;
        } else {
          const candidates = new Set(
            effectiveEndpointIds
              .map((id) => moduleByEndpointId.get(id))
              .filter((id): id is number => Boolean(id))
          );
          if (candidates.size === 1) {
            resolvedModuleId = [...candidates][0];
            moduleStats.endpoint++;
          } else {
            resolvedModuleId = null;
            moduleStats.unclassified++;
          }
        }
      }
      const provenance = rawTaskId ? taskProvenance.get(rawTaskId) : undefined;
      const generationTaskId = provenance ? rawTaskId : null;
      const citedScenarioId = Number(c.scenario_id) || 0;
      const scenarioId = citedScenarioId && validScenarioIds.has(citedScenarioId) ? citedScenarioId : null;
      const tags = splitTags(c.tags ?? []);
      if (scenarioId && !tags.includes('E2E')) tags.push('E2E');
      if (generationTaskId && !tags.includes('AI生成')) tags.push('AI生成');
      const caseId = await insertAiCase({
        projectId,
        moduleId: resolvedModuleId,
        title: String(c.title).trim(),
        priority: mapPriority(c.priority),
        type: c.type || '功能',
        tags: JSON.stringify(tags),
        precondition: formatNumberedList(c.precondition),
        steps: JSON.stringify(splitSteps(c.steps ?? [])),
        // 预期结果按「步骤N预期：」分组落库；分组原样保留，无法归属步骤时才退回编号整洁化
        expected: normalizeExpectedForImport(c.expected, splitSteps(c.steps ?? [])),
        author: actor.display_name || actor.username || '',
        requirementPointId,
        scenarioId,
        generationTaskId,
        generationModel: provenance?.model ?? null,
        generationPromptVersion: provenance?.promptVersion ?? null,
        generatedAt: provenance?.generatedAt ?? null,
      }, tx);
      if (scenarioId) scenariosLinked += 1;
      await assignGeneratedCaseIdentifier(projectId, resolvedModuleId, caseId, tx);
      if (testPointId) {
        await insertCaseTestPointLink(caseId, testPointId, projectId, tx);
        testPointsLinked += 1;
      }
      if (effectiveEndpointIds.length) await replaceCaseEndpoints(caseId, effectiveEndpointIds, tx);
      if (generationTaskId) generationLinked++;
      inserted++;
    }
    // 导入与任务消费同事务：导入成功后任务立即标记已消费，响应丢失后的重试不会重复落库
    const consumedAt = now();
    for (const taskId of taskIds) await markExtractionTaskConsumedCoalesce(taskId, consumedAt, tx);
  });
  scheduleProjectIndex(projectId);
  return { inserted, modules: moduleStats, endpoints: endpointStats, generation_linked: generationLinked, test_points_linked: testPointsLinked, scenarios_linked: scenariosLinked };
}
