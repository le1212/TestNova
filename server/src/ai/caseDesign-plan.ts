/** 需求测试点/用例生成：plan。 */
/** Requirement test-point extraction, case generation and failure analysis. */
import { generateCasesWithReport } from './caseDesign-report.js';
import { type TestPoint, loadPointAnalysisByIds } from './caseDesign-pointsA.js';
import { type CaseGenerationProgress, type GeneratedCase } from './caseDesign-scenarios.js';

import { listModuleTreeRows } from '../modules/modtree/public.js';
import { CASE_BATCH_POINTS, MAX_CASES_PER_CALL, planCaseBatches, type CaseBatchPlan, type CaseBatchPoint } from './caseBatchPlan.js';
import { type CaseBatchCheckpointEntry } from '../modules/tasks/index.js';
import { listPointEndpointRows, listRequirementPointBriefs } from '../modules/ai/index.js';

/** 长文档分块后逐块调用模型（单次十秒级），以小并发池执行；并发再高容易触发服务限流（client 已带 429 退避）。 */
export const MODULE_CATALOG_CHAR_BUDGET = 3600;

/**
 * 测试点 → 权威端：点级端优先，缺失时继承所属文档端（单原型文档的文档端即权威）。
 * pointIds 与 testPoints 一一对应；未归属/不存在的点返回 null，生成侧才允许 AI 自行判断。
 */
export async function resolveTestPointEndpoints(
  projectId: number,
  pointIds: Array<number | null> | undefined,
  length: number
): Promise<Array<{ id: number; name: string } | null>> {
  const result = new Array<{ id: number; name: string } | null>(length).fill(null);
  if (!pointIds || pointIds.length !== length) return result;
  const linked = [...new Set(pointIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  if (!linked.length) return result;
  const rows = await listPointEndpointRows(projectId, linked);
  const byPoint = new Map(
    rows
      .filter((row) => row.endpoint_id != null && row.endpoint_name)
      .map((row) => [Number(row.id), { id: Number(row.endpoint_id), name: String(row.endpoint_name) }] as const)
  );
  pointIds.forEach((id, index) => {
    const endpoint = id == null ? null : byPoint.get(Number(id));
    if (endpoint) result[index] = endpoint;
  });
  return result;
}

/** 模块受控提名清单：AI 只能从项目模块树中选（填编号），服务端按编号校验；清单外/编造一律置空降级，不阻塞生成。
 *  条目用「父路径/名称」格式，深度无关；父级缺失/成环的孤儿平铺在末尾，保证每个模块都出现在清单里。 */
export async function buildModuleCatalog(projectId: number): Promise<{ nameById: Map<number, string>; catalog: string }> {
  const rows = (await listModuleTreeRows(projectId)).map((row) => ({ id: row.id, name: row.name, parent_id: row.parent_id }));
  const nameById = new Map(rows.map((m) => [m.id, m.name]));
  const childrenByParent = new Map<number | null, Array<{ id: number; name: string }>>();
  for (const m of rows) {
    const parentKey = m.parent_id != null && nameById.has(m.parent_id) ? m.parent_id : null;
    const list = childrenByParent.get(parentKey) || [];
    list.push({ id: m.id, name: m.name });
    childrenByParent.set(parentKey, list);
  }
  const lines: string[] = [];
  const visited = new Set<number>();
  const walk = (parentId: number | null, path: string) => {
    for (const child of childrenByParent.get(parentId) || []) {
      visited.add(child.id);
      const currentPath = path ? `${path}/${child.name}` : child.name;
      lines.push(`#${child.id} ${currentPath}`);
      walk(child.id, currentPath);
    }
  };
  walk(null, '');
  for (const m of rows) {
    if (!visited.has(m.id)) lines.push(`#${m.id} ${m.name}`);
  }
  let catalog = lines.join('；');
  if (catalog.length > MODULE_CATALOG_CHAR_BUDGET) {
    catalog = `${catalog.slice(0, MODULE_CATALOG_CHAR_BUDGET)}…（模块过多已截断，只允许从已展示的编号中选择）`;
  }
  return { nameById, catalog };
}

export interface GenerateCasesOptions {
  count?: number;
  style?: '简短' | '详细';
  pointIds?: Array<number | null>;
  context?: string;
  docContext?: string;
  /** 团队自定义模板（对标 MeterSphere 用例模板/设计方法配置）：create 时冻结进任务 scope */
  template?: { system_template: string; design_methods: string[] } | null;
  /** 与 testPoints 一一对应的需求文档 id：多文档批量生成时按文档分批并注入各自的【文档理解】 */
  pointRequirementIds?: Array<number | null>;
  /** 需求文档 id → 文档理解上下文；仅多文档/跨文档生成时使用 */
  docContextById?: Map<number, string | null>;
  /** 批次断点：后台任务专用；同步接口不传则保持原有一次性生成语义 */
  checkpoint?: CaseGenerationCheckpoint;
  signal?: AbortSignal;
  onProgress?: (_progress: CaseGenerationProgress) => void;
}

export interface CaseGenerationCheckpoint {
  entries: CaseBatchCheckpointEntry<GeneratedCase>[];
  save: (_entry: CaseBatchCheckpointEntry<GeneratedCase>) => Promise<void>;
}

export interface CaseGenerationResult {
  cases: GeneratedCase[];
  failures: string[];
  totalTarget: number;
}

export interface PlannedCaseBatch<T extends CaseBatchPoint> extends CaseBatchPlan<T> {
  /** 本批测试点在全局 testPoints 中的下标：source_point 是批内局部序号，必须按下标数组映射回全局点 */
  indexes: number[];
  /** 本批所属需求文档 id（null = 未归属/不区分文档） */
  docKey: number | null;
}

/** 文档 id 归一化：非法/零值统一归到 0（未归属组）。 */
export function normalizeDocId(value: unknown): number {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

/**
 * 跨文档批次规划：按需求文档分组后分别规划批次，保证同一批测试点只共享一个【文档理解】。
 * 总量沿用全局 planCaseBatches 的口径，再按点数占比分摊到各文档（最大余数法），
 * 单文档组内仍受 CASE_BATCH_POINTS 点/批与 50 条/次的安全线约束。
 */
export function planCaseBatchesByDocument<T extends CaseBatchPoint>(
  testPoints: T[],
  pointRequirementIds: Array<number | null>,
  requestedCount?: number
): { totalTarget: number; batches: PlannedCaseBatch<T>[] } {
  if (!testPoints.length) return { totalTarget: 0, batches: [] };
  const groupIndexes = new Map<number, number[]>();
  testPoints.forEach((_, index) => {
    const docKey = normalizeDocId(pointRequirementIds[index]);
    const list = groupIndexes.get(docKey) || [];
    list.push(index);
    groupIndexes.set(docKey, list);
  });
  const { totalTarget } = planCaseBatches(testPoints, requestedCount);
  const groups = [...groupIndexes.entries()];
  const shares = groups.map(([, indexes]) => (totalTarget * indexes.length) / testPoints.length);
  const capacities = groups.map(([, indexes]) => Math.max(1, Math.ceil(indexes.length / CASE_BATCH_POINTS)) * MAX_CASES_PER_CALL);
  const targets = groups.map((_, index) => Math.min(capacities[index], Math.floor(shares[index])));
  let remaining = totalTarget - targets.reduce((sum, target) => sum + target, 0);
  const byRemainder = shares
    .map((share, index) => ({ index, remainder: share - Math.floor(share) }))
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index);
  while (remaining > 0) {
    let progressed = false;
    for (const { index } of byRemainder) {
      if (remaining <= 0) break;
      if (targets[index] >= capacities[index]) continue;
      targets[index] += 1;
      remaining -= 1;
      progressed = true;
    }
    if (!progressed) break;
  }

  const batches: PlannedCaseBatch<T>[] = [];
  groups.forEach(([docKey, indexes], groupIndex) => {
    if (targets[groupIndex] <= 0) return;
    const groupPoints = indexes.map((index) => testPoints[index]);
    const plan = planCaseBatches(groupPoints, targets[groupIndex]);
    for (const batch of plan.batches) {
      if (batch.target <= 0) continue;
      const globalIndexes = indexes.slice(batch.offset, batch.offset + batch.points.length);
      batches.push({
        ...batch,
        offset: globalIndexes[0],
        indexes: globalIndexes,
        docKey: docKey > 0 ? docKey : null,
      });
    }
  });
  return { totalTarget, batches };
}

export async function generateCases(
  projectId: number,
  testPoints: TestPoint[],
  opts: GenerateCasesOptions = {}
): Promise<GeneratedCase[]> {
  return (await generateCasesWithReport(projectId, testPoints, opts)).cases;
}

export interface RequirementPointContext {
  id: number;
  title: string;
  description: string;
  analysis: string;
}

/**
 * 生成用例的事实来源：需求点完整描述 + 点级分析。
 * 历史实现只把测试点的一句 detail 传给模型，模型只能按通用经验补全；这里把原文补齐，
 * 并只在属于当前项目时返回，避免跨项目读取。
 */
export async function loadRequirementPointContexts(projectId: number, pointIds?: Array<number | null>): Promise<Map<number, RequirementPointContext>> {
  const ids = [...new Set((pointIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return new Map();
  const rows = await listRequirementPointBriefs(projectId, ids);
  const analysisById = await loadPointAnalysisByIds(ids);
  const out = new Map<number, RequirementPointContext>();
  for (const row of rows) {
    out.set(Number(row.id), {
      id: Number(row.id),
      title: String(row.title || ''),
      description: String(row.description || '').slice(0, 4_000),
      analysis: analysisById.get(Number(row.id)) || '',
    });
  }
  return out;
}

/** 入口判定：前置条件/首步里出现这些词，视为已写明「从系统入口进入被测页面」。 */
