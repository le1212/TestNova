/** 用例复用预检与查重：AI 生成用例前的「已有用例关联」提示、导入前的疑似重复标记。 */
import { normalizeForMatch } from '../../../lib/textNormalize.js';
import {
  listExistingCasesForPoints,
  listProjectCaseTitles,
  listTitleDuplicateCandidates,
} from '../repositories/caseReuse.js';

export interface ExistingCaseBrief {
  id: number;
  title: string;
  priority: string;
  status: string;
}

export interface PointExistingCases {
  requirement_point_id: number;
  point_title: string;
  cases: ExistingCaseBrief[];
}

/** 点级复用预检：只查点级专项用例（scenario_id IS NULL）。
 *  E2E 是整链用例，不能替代该点的专项设计，否则「已有用例」会把用户挡在点级生成之外。 */
export async function findExistingCasesForPoints(projectId: number, pointIds: Array<number | null | undefined>): Promise<PointExistingCases[]> {
  // Number(null) 为 0，用 id > 0 排除空归属，防 0 混进 IN 查询
  const ids = [...new Set(pointIds.map(Number).filter((id) => Number.isFinite(id) && id > 0))];
  if (!ids.length) return [];
  const rows = await listExistingCasesForPoints(projectId, ids);
  const grouped = new Map<number, PointExistingCases>();
  for (const row of rows) {
    let bucket = grouped.get(row.requirement_point_id);
    if (!bucket) {
      bucket = { requirement_point_id: row.requirement_point_id, point_title: row.point_title, cases: [] };
      grouped.set(row.requirement_point_id, bucket);
    }
    bucket.cases.push({ id: row.id, title: row.title, priority: row.priority, status: row.status });
  }
  return [...grouped.values()];
}

export interface TitleDuplicate {
  index: number;
  case_id: number;
  title: string;
  kind: 'exact' | 'normalized';
}

/** 与库内已有用例的标题查重：完全一致标 exact，去标点空格后一致标 normalized；只标记不拦截。 */
export async function findTitleDuplicates(projectId: number, titles: string[]): Promise<TitleDuplicate[]> {
  if (!titles.length) return [];
  const rows = await listProjectCaseTitles(projectId);
  const index = new Map<string, { id: number; title: string }>();
  for (const row of rows) {
    const key = normalizeForMatch(row.title);
    if (key && !index.has(key)) index.set(key, { id: row.id, title: row.title });
  }
  const duplicates: TitleDuplicate[] = [];
  titles.forEach((raw, idx) => {
    const key = normalizeForMatch(raw);
    if (!key) return;
    const hit = index.get(key);
    if (!hit) return;
    duplicates.push({ index: idx, case_id: hit.id, title: hit.title, kind: String(raw).trim() === hit.title.trim() ? 'exact' : 'normalized' });
  });
  return duplicates;
}

export interface TitleDuplicateHit {
  id: number;
  external_id: string | null;
  title: string;
  module: string;
  updated_at: string;
  kind: 'exact' | 'normalized';
}

/** 由 module1/2/3 三列拼出「三级 / 二级 / 一级」展示路径，空层级跳过 */
export function CASE_MODULE_PATH_NAMES(...names: Array<string | null | undefined>): string {
  return [names[2], names[1], names[0]].filter((name) => name != null && String(name).trim() !== '').join(' / ');
}

/** 单标题查重（创建/编辑保存前确认用）：去首尾空格精确优先，归一化兜底；excludeId 供编辑场景排除自身。 */
export async function findTitleDuplicateHit(projectId: number, title: string, excludeId?: number | null): Promise<TitleDuplicateHit | null> {
  const raw = String(title || '').trim();
  const key = normalizeForMatch(raw);
  if (!raw || !key) return null;
  const excluded = Number(excludeId) > 0 ? Number(excludeId) : 0;
  const rows = await listTitleDuplicateCandidates(projectId, excluded);
  const toHit = (row: typeof rows[number], kind: 'exact' | 'normalized'): TitleDuplicateHit => ({
    id: row.id,
    external_id: row.external_id,
    title: row.title,
    module: CASE_MODULE_PATH_NAMES(row.module1_name, row.module2_name, row.module3_name),
    updated_at: row.updated_at,
    kind,
  });
  let normalizedHit: TitleDuplicateHit | null = null;
  for (const row of rows) {
    if (row.title.trim() === raw) return toHit(row, 'exact');
    if (!normalizedHit && normalizeForMatch(row.title) === key) normalizedHit = toHit(row, 'normalized');
  }
  return normalizedHit;
}
