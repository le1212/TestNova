/**
 * 测试点保存服务：测试点工作台（REST PUT /testpoints/replace）与 MCP save_test_points 共用。
 *
 * 两种模式：
 * - replace：工作台语义——带 id 的增量更新、未带 id 新增、列表外既有行删除（人工核对后的全量提交）；
 * - append：AI 批量落库语义——只新增，不删不改；按标题去重跳过已存在条目，避免重复提取造成堆积。
 * 归属校验、设计字段归一化与质量标记在同一处，保证两个入口落库口径一致。
 */
import { asyncDb, now } from '../db.js';
import { assessTestPointDesign, composeTestPointDetail, type TestPointDesignFields } from '../ai/testPointDesign.js';
import type { AsyncDatabase, AsyncQueryable } from '../db/async.js';
import {
  deleteTestPointsExcept,
  findPrototypeBoardById,
  findRequirementInProject,
  findRequirementPointInRequirement,
  insertTestPoint,
  listTestPointTitlesForRequirement,
  listTestPointsForRequirement,
  updateTestPointInRequirement,
} from '../modules/requirements/public.js';

export class TestPointSaveError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '测试点保存失败'));
    this.name = 'TestPointSaveError';
  }
}

/** 测试点设计字段归一化：长度上限与 test_points 列一致；detail 由服务端确定性拼装，质量状态同源计算。 */
export function testPointDesignPayload(raw: any, requireEvidence = true): TestPointDesignFields & { quality_status: string; detail: string } {
  const fields: TestPointDesignFields = {
    title: String(raw?.title || '').trim().slice(0, 300),
    category: String(raw?.category || '').slice(0, 50),
    priority: raw?.priority ? String(raw.priority).slice(0, 10) : undefined,
    technique: raw?.technique ? String(raw.technique).slice(0, 50) : undefined,
    precondition: raw?.precondition ? String(raw.precondition).slice(0, 1_000) : undefined,
    method: raw?.method ? String(raw.method).slice(0, 1_000) : undefined,
    test_data: raw?.test_data ? String(raw.test_data).slice(0, 1_000) : undefined,
    expected: raw?.expected ? String(raw.expected).slice(0, 2_000) : undefined,
    source_excerpt: raw?.source_excerpt ? String(raw.source_excerpt).slice(0, 500) : undefined,
    source_ref: raw?.source_ref ? String(raw.source_ref).slice(0, 200) : undefined,
    detail: raw?.detail ? String(raw.detail).slice(0, 2_000) : undefined,
  };
  const detail = composeTestPointDetail(fields) || '';
  return { ...fields, detail, quality_status: assessTestPointDesign({ ...fields, detail }, { requireEvidence }).status };
}

export async function normalizePointLink(database: AsyncQueryable = asyncDb, requirementId: number, rawId: unknown): Promise<number | null> {
  const pointId = Number(rawId);
  if (!pointId) return null;
  const row = await findRequirementPointInRequirement(pointId, requirementId, database);
  return row ? row.id : null;
}

export async function normalizeBoardLink(database: AsyncQueryable = asyncDb, rawId: unknown): Promise<number | null> {
  const boardId = Number(rawId);
  if (!boardId) return null;
  const row = await findPrototypeBoardById(boardId, database);
  return row ? row.id : null;
}

export interface SaveTestPointsInput {
  project_id: number;
  requirement_id: number;
  points: any[];
  mode?: 'append' | 'replace';
}

/** 保存某需求文档的测试点；返回保存后的全量行（append 模式也返回该需求下全部测试点，便于调用方核对）。 */
export async function saveTestPointsForRequirement(
  database: AsyncDatabase = asyncDb,
  input: SaveTestPointsInput,
): Promise<{ count: number; inserted: number; skipped: number; points: any[] }> {
  const projectId = Number(input.project_id);
  const requirementId = Number(input.requirement_id);
  const mode = input.mode === 'append' ? 'append' : 'replace';
  if (!projectId || !requirementId || !Array.isArray(input.points)) {
    throw new TestPointSaveError(400, { error: '项目、需求与测试点列表必填' });
  }
  const requirement = await findRequirementInProject(requirementId, projectId, database);
  if (!requirement) {
    throw new TestPointSaveError(404, { error: '需求文档不存在或不属于该项目' });
  }
  // 空标题行不能静默丢弃：replace 模式下被过滤的行其 id 不进 keepIds，已有行会被 DELETE
  const invalidRows = input.points
    .map((point: any, index: number) => ({ index: index + 1, title: String(point?.title || '').trim() }))
    .filter((row: { title: string }) => !row.title);
  if (invalidRows.length) {
    throw new TestPointSaveError(400, {
      error: `第 ${invalidRows.map((row: { index: number }) => row.index).join('、')} 条测试点缺少标题，请补齐或删除该行后再保存`,
      invalid_rows: invalidRows,
    });
  }
  const items: Array<Record<string, any>> = [];
  for (const point of input.points) {
    const source = point.source === 'user' ? 'user' : 'ai';
    items.push({
      id: point.id ? Number(point.id) : null,
      ...testPointDesignPayload(point, source === 'ai'),
      source,
      requirement_point_id: await normalizePointLink(database, requirementId, point.requirement_point_id),
      prototype_board_id: await normalizeBoardLink(database, point.prototype_board_id),
    });
  }
  const insertItem = async (item: typeof items[number]): Promise<void> => {
    await insertTestPoint({
      projectId,
      requirementId,
      title: item.title,
      category: item.category,
      priority: item.priority ?? null,
      technique: item.technique ?? null,
      precondition: item.precondition ?? null,
      method: item.method ?? null,
      test_data: item.test_data ?? null,
      expected: item.expected ?? null,
      source_excerpt: item.source_excerpt ?? null,
      source_ref: item.source_ref ?? null,
      detail: item.detail,
      quality_status: item.quality_status,
      source: item.source,
      requirement_point_id: item.requirement_point_id,
      prototype_board_id: item.prototype_board_id,
    }, database);
  };
  let inserted = 0;
  let skipped = 0;
  await database.tx(async () => {
    if (mode === 'append') {
      // AI 追加语义：只新增；同需求下已存在的标题（trim + 大小写不敏感）跳过，重复提取不会堆积
      const existingTitles = new Set(
        (await listTestPointTitlesForRequirement(projectId, requirementId, database))
          .map((title) => String(title || '').trim().toLowerCase()),
      );
      for (const item of items) {
        const key = item.title.toLowerCase();
        if (existingTitles.has(key)) {
          skipped += 1;
          continue;
        }
        existingTitles.add(key);
        await insertItem(item);
        inserted += 1;
      }
      return;
    }
    const keepIds = items.map((item) => item.id).filter((id): id is number => id !== null);
    await deleteTestPointsExcept(projectId, requirementId, keepIds, database);
    for (const item of items) {
      if (item.id !== null) {
        await updateTestPointInRequirement(item.id, {
          title: item.title,
          category: item.category,
          priority: item.priority ?? null,
          technique: item.technique ?? null,
          precondition: item.precondition ?? null,
          method: item.method ?? null,
          test_data: item.test_data ?? null,
          expected: item.expected ?? null,
          source_excerpt: item.source_excerpt ?? null,
          source_ref: item.source_ref ?? null,
          detail: item.detail,
          quality_status: item.quality_status,
          source: item.source,
          requirement_point_id: item.requirement_point_id,
          prototype_board_id: item.prototype_board_id,
        }, requirementId, now(), database);
      } else {
        await insertItem(item);
        inserted += 1;
      }
    }
  });
  const rows = await listTestPointsForRequirement(projectId, requirementId, database);
  return { count: rows.length, inserted, skipped, points: rows };
}
