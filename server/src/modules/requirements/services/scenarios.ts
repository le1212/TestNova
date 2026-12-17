/** 需求业务场景覆盖聚合：场景 = 需求点有序串联，E2E 覆盖与步骤点覆盖分开计算。 */
import { asyncDb, now } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import {
  listProjectScenarioCoverageRows,
  listRequirementScenarioSummaryRows,
  listScenarioItemRows,
} from '../repositories/requirements.js';
import { ApiError } from '../../../errors.js';
import { listRequirementPointTitles } from '../repositories/points.js';
import {
  deleteScenarioItems,
  deleteScenario,
  insertScenarioItem,
  insertScenario as insertScenarioRow,
  nextScenarioSort,
  updateScenario,
} from '../repositories/scenarios.js';
import { requireProjectPermission, requireRequirementPermission, requireScenarioPermission } from './access.js';

export const SCENARIO_KIND_LABELS: Record<string, string> = { main: '主流程', alternative: '备选流', exception: '异常流' };

export interface ScenarioSummary {
  id: number;
  requirement_id: number;
  name: string;
  kind: string;
  description: string;
  sort: number;
  /** 场景步骤总数（含自由步骤，同一需求点重复出现计多次）。 */
  item_count: number;
  /** 去重后的关联需求点数：同一需求点可在流程中重复经过，不能按步骤数计。 */
  linked_count: number;
  covered_point_count: number;
  /** 步骤点覆盖：至少关联 1 个需求点，且关联点全部有用例（点级覆盖，不代表整条流程被验证）。 */
  point_covered: boolean;
  /** 关联的 E2E 用例数：cases.scenario_id = 场景 id 且未删除。 */
  e2e_case_count: number;
  /** E2E 覆盖：至少一条用例串起场景全链路（不是每个步骤各一条点级用例）。 */
  e2e_covered: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ScenarioCoverageRow extends ScenarioSummary {
  requirement_name: string;
}

export interface ScenarioItemRow {
  id: number;
  requirement_point_id: number | null;
  label: string;
  position: number;
  point_title: string | null;
  point_priority: string | null;
  case_count: number;
}

export interface RequirementScenarioDetail extends ScenarioSummary {
  items: ScenarioItemRow[];
}

export interface ScenarioCoverage {
  total: number;
  point_covered: number;
  point_rate: number;
  e2e_covered: number;
  e2e_rate: number;
  scenarios: ScenarioCoverageRow[];
  point_uncovered: ScenarioCoverageRow[];
  e2e_uncovered: ScenarioCoverageRow[];
}

function parseScenarioSummary(row: any): ScenarioSummary {
  const linkedCount = Number(row.linked_count || 0);
  const coveredPointCount = Number(row.covered_point_count || 0);
  const e2eCaseCount = Number(row.e2e_case_count || 0);
  return {
    id: Number(row.id),
    requirement_id: Number(row.requirement_id),
    name: row.name,
    kind: row.kind,
    description: row.description || '',
    sort: Number(row.sort || 0),
    item_count: Number(row.item_count || 0),
    linked_count: linkedCount,
    covered_point_count: coveredPointCount,
    point_covered: linkedCount > 0 && coveredPointCount >= linkedCount,
    e2e_case_count: e2eCaseCount,
    e2e_covered: e2eCaseCount > 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function percentage(covered: number, total: number): number {
  return total ? Math.round((covered / total) * 100) : 0;
}

/** 项目级场景覆盖：E2E 覆盖与步骤点覆盖分别聚合，避免用点级用例冒充端到端验证。 */
export function buildScenarioCoverage(rows: any[]): ScenarioCoverage {
  const scenarios: ScenarioCoverageRow[] = rows.map((row) => ({
    ...parseScenarioSummary(row),
    requirement_name: String(row.requirement_name || ''),
  }));
  const pointCovered = scenarios.filter((item) => item.point_covered).length;
  const e2eCovered = scenarios.filter((item) => item.e2e_covered).length;
  return {
    total: scenarios.length,
    point_covered: pointCovered,
    point_rate: percentage(pointCovered, scenarios.length),
    e2e_covered: e2eCovered,
    e2e_rate: percentage(e2eCovered, scenarios.length),
    scenarios,
    point_uncovered: scenarios.filter((item) => !item.point_covered),
    e2e_uncovered: scenarios.filter((item) => !item.e2e_covered),
  };
}

/** 项目级场景覆盖：底层纯读，供报告/统计在已校验版本归属后复用。 */
export async function scenarioCoverageByProject(projectId: number, database: AsyncQueryable = asyncDb): Promise<ScenarioCoverage> {
  return buildScenarioCoverage(await listProjectScenarioCoverageRows(projectId, database));
}

/** 路由读入口：先按项目校验 story.read，再复用覆盖口径。 */
export async function scenarioCoverageForActor(actorId: number, projectId: number): Promise<ScenarioCoverage> {
  await requireProjectPermission(actorId, projectId, 'story.read');
  return scenarioCoverageByProject(projectId);
}

/** 单份需求文档的场景列表（含步骤明细）：写接口与读接口共用同一份覆盖口径。 */
export async function listRequirementScenarios(
  actorId: number,
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementScenarioDetail[]> {
  await requireRequirementPermission(actorId, requirementId, 'story.read');
  const rows = await listRequirementScenarioSummaryRows(requirementId, database);
  const details: RequirementScenarioDetail[] = [];
  for (const row of rows) {
    const items = await listScenarioItemRows(Number(row.id), database) as ScenarioItemRow[];
    details.push({ ...parseScenarioSummary(row), items });
  }
  return details;
}


/* ---------- 场景写入（需求场景路由） ---------- */

const SCENARIO_KINDS = ['main', 'alternative', 'exception'] as const;
type ScenarioKind = (typeof SCENARIO_KINDS)[number];

export interface ScenarioItemInput {
  requirement_point_id?: number | null;
  label?: string;
}

/** 场景写入校验失败：带状态与错误码，由路由统一转成响应。 */
export class ScenarioWriteError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly payload?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ScenarioWriteError';
  }
}

function normalizeKind(value: unknown): ScenarioKind {
  return SCENARIO_KINDS.includes(value as ScenarioKind) ? (value as ScenarioKind) : 'main';
}

/** 文档需求点 id → 标题：场景步骤只允许引用本需求文档的需求点。 */
async function docPointMap(requirementId: number): Promise<Map<number, string>> {
  return new Map(
    (await listRequirementPointTitles(requirementId)).map((row) => [Number(row.id), String(row.title || '')]),
  );
}

/** 归一化步骤：挂到需求点的步骤以需求点标题为准快照 label，未挂载的保留自由文本。 */
function normalizeItems(rawItems: unknown, points: Map<number, string>) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  const items: Array<{ requirement_point_id: number | null; label: string }> = [];
  for (const raw of list as ScenarioItemInput[]) {
    const text = String(raw?.label || '').trim();
    const pointId = Number(raw?.requirement_point_id);
    if (Number.isInteger(pointId) && pointId > 0) {
      const title = points.get(pointId);
      if (title === undefined) throw new ScenarioWriteError(400, 'cross_document_reference', '需求点不属于该需求文档');
      items.push({ requirement_point_id: pointId, label: title });
      continue;
    }
    if (text) items.push({ requirement_point_id: null, label: text });
  }
  return items;
}

async function replaceItems(
  scenarioId: number,
  items: Array<{ requirement_point_id: number | null; label: string }>,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await deleteScenarioItems(scenarioId, database);
  for (const [index, item] of items.entries()) {
    await insertScenarioItem({
      scenarioId,
      requirementPointId: item.requirement_point_id,
      label: item.label,
      position: index,
    }, database);
  }
}

async function insertScenario(
  requirementId: number,
  body: any,
  points: Map<number, string>,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const name = String(body?.name || '').trim();
  if (!name) throw new ScenarioWriteError(400, 'name_required', '场景名称必填');
  const id = await insertScenarioRow({
    requirementId,
    name,
    kind: normalizeKind(body?.kind),
    description: String(body?.description || ''),
    sort: await nextScenarioSort(requirementId, database),
  }, database);
  await replaceItems(id, normalizeItems(body?.items, points), database);
  return id;
}

/** 访问守卫抛的是 ApiError；这里转成场景写错误，保持路由既有错误码/响应契约。 */
function rethrowScenarioAccess(error: unknown): never {
  if (error instanceof ApiError) {
    const body = (error.body || {}) as Record<string, unknown>;
    throw new ScenarioWriteError(
      error.status,
      String(body.error || 'scenario_access_denied'),
      error.message,
      body,
    );
  }
  throw error;
}

async function assertRequirementWrite(actorId: number, requirementId: number): Promise<void> {
  try {
    await requireRequirementPermission(actorId, requirementId, 'story.write');
  } catch (error) {
    rethrowScenarioAccess(error);
  }
}

/** 权限：场景不存在或跨项目一律 404，项目内缺 story.write 则 403。 */
async function assertScenarioAccess(scenarioId: number, actorId: number) {
  try {
    return await requireScenarioPermission(actorId, scenarioId, 'story.write');
  } catch (error) {
    rethrowScenarioAccess(error);
  }
}

export async function createRequirementScenario(actorId: number, requirementId: number, body: any): Promise<{ id: number }> {
  await assertRequirementWrite(actorId, requirementId);
  const points = await docPointMap(requirementId);
  const id = await asyncDb.tx((tx) => insertScenario(requirementId, body || {}, points, tx));
  return { id };
}

/** 批量落库：AI 提取的场景草案一次采纳。 */
export async function createRequirementScenariosBatch(actorId: number, requirementId: number, body: any): Promise<{ ids: number[] }> {
  await assertRequirementWrite(actorId, requirementId);
  const drafts = Array.isArray(body?.scenarios) ? body.scenarios : [];
  if (!drafts.length) throw new ScenarioWriteError(400, 'scenarios_required', '缺少场景草案', { error: '缺少场景草案' });
  const points = await docPointMap(requirementId);
  const ids = await asyncDb.tx(async (tx) => {
    const out: number[] = [];
    for (const draft of drafts) out.push(await insertScenario(requirementId, draft, points, tx));
    return out;
  });
  return { ids };
}

export async function updateRequirementScenario(scenarioId: number, body: any, actorId: number): Promise<{ ok: true }> {
  const scenario = await assertScenarioAccess(scenarioId, actorId);
  const name = String(body?.name || '').trim();
  if (!name) throw new ScenarioWriteError(400, 'name_required', '场景名称必填', { error: '场景名称必填' });
  const points = await docPointMap(Number(scenario.requirement_id));
  await asyncDb.tx(async (tx) => {
    await updateScenario(scenarioId, {
      name,
      kind: normalizeKind(body.kind),
      description: String(body.description || ''),
      updatedAt: now(),
    }, tx);
    // 步骤整表替换：顺序即数组顺序，避免排序字段维护成本
    if (Array.isArray(body.items)) await replaceItems(Number(scenario.id), normalizeItems(body.items, points), tx);
  });
  return { ok: true };
}

export async function deleteRequirementScenario(scenarioId: number, actorId: number): Promise<{ ok: true }> {
  await assertScenarioAccess(scenarioId, actorId);
  await deleteScenario(scenarioId);
  return { ok: true };
}
