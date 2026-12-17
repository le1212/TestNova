import { placeholders, uniquePositiveIds } from './regressionShared.js';

export { type BaselineCase, findProjectRegressionSettingsRow, listBaselineCases, type ProjectRegressionSettingsRow, upsertProjectRegressionSettings } from './regressionBaseline.js';
export { type DefectCaseRow, type DefectRegressionContextRow, type DefectRegressionEligibleCase, type DefectRegressionRoundRow, findDefectRegressionContext, findLatestProjectVersionId, listDefectCaseIds, listDefectRegressionEligibleCases, listDefectRegressionRoundRows, listRecentCaseExecutors, type RecentExecution, setRoundRegressionDefect } from './regressionDefects.js';

/**
 * 回归域数据访问：项目回归设置、核心回归基线、推送候选、回归批次、缺陷回归与批次自动化。
 * 只包含 SQL 与行映射，不含 HTTP 语义与业务编排；异步函数末参可注入事务连接。
 *
 * 文件末尾的 *Sync 函数仅供同步适配层（services/regression/automation.ts 与
 * services/defectRegression.ts 的同步导出）过渡使用，不参与 asyncDb 事务队列。
 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

export interface RequirementPointMappingRow {
  requirement_point_id: number;
  path_glob: string;
  keyword: string;
  title: string;
}

export async function listRequirementPointMappings(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointMappingRow[]> {
  return database.all<RequirementPointMappingRow>(`
    SELECT m.requirement_point_id, m.path_glob, m.keyword, p.title
    FROM requirement_point_paths m
    JOIN requirement_points p ON p.id = m.requirement_point_id
    JOIN requirements r ON r.id = p.requirement_id
    WHERE m.project_id = ?
  `, [projectId]);
}

export interface RequirementPointRow {
  id: number;
  title: string;
  description: string | null;
  requirement_name: string | null;
}

export async function listRequirementPointRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointRow[]> {
  return database.all<RequirementPointRow>(`
    SELECT p.id, p.title, p.description, r.name AS requirement_name
    FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
    WHERE r.project_id = ?
  `, [projectId]);
}

export interface RecalledCaseRow {
  id: number;
  title: string;
  priority: string;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
  requirement_point_id: number | null;
  module_name: string | null;
}

export async function listActiveCasesByRequirementPoints(
  projectId: number,
  pointIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<RecalledCaseRow[]> {
  const ids = uniquePositiveIds(pointIds);
  if (!ids.length) return [];
  return database.all<RecalledCaseRow>(`
    SELECT c.id, c.title, c.priority, c.precondition, c.steps, c.expected, c.requirement_point_id,
      COALESCE(m3.name, m2.name, m1.name) AS module_name
    FROM cases c
    LEFT JOIN modules m1 ON m1.id = c.module_id
    LEFT JOIN modules m2 ON m2.id = m1.parent_id
    LEFT JOIN modules m3 ON m3.id = m2.parent_id
    WHERE c.project_id = ? AND c.deleted_at IS NULL AND c.status = 'active'
      AND c.requirement_point_id IN (${placeholders(ids.length)})
  `, [projectId, ...ids]);
}

export interface CaseRequirementPointRow {
  id: number;
  requirement_point_id: number | null;
  point_title: string | null;
}

export async function listCaseRequirementPoints(
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<CaseRequirementPointRow[]> {
  const ids = uniquePositiveIds(caseIds);
  if (!ids.length) return [];
  return database.all<CaseRequirementPointRow>(`
    SELECT c.id, c.requirement_point_id, p.title AS point_title
    FROM cases c LEFT JOIN requirement_points p ON p.id = c.requirement_point_id
    WHERE c.id IN (${placeholders(ids.length)})
  `, ids);
}

export async function listFrequentlyRejectedCaseIds(
  projectId: number,
  windowDays: number,
  threshold: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ case_id: number }>(`
    SELECT case_id FROM regression_candidates
    WHERE project_id = ? AND status = 'rejected'
      AND updated_at >= datetime('now', ?)
    GROUP BY case_id
    HAVING COUNT(*) >= ?
  `, [projectId, `-${windowDays} days`, threshold]);
  return rows.map((row) => Number(row.case_id));
}

export async function listActiveCaseIds(
  projectId: number,
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const ids = uniquePositiveIds(caseIds);
  if (!ids.length) return [];
  const rows = await database.all<{ id: number }>(`
    SELECT id FROM cases
    WHERE project_id = ? AND deleted_at IS NULL AND status = 'active'
      AND id IN (${placeholders(ids.length)})
  `, [projectId, ...ids]);
  return rows.map((row) => Number(row.id));
}

/* ---------------- 推送 → 候选 ---------------- */

export interface RegressionCandidateRow {
  id: number;
  project_id: number;
  repository_id: number;
  push_id: number;
  case_id: number;
  reason_type: string;
  reasons_json: string;
  score: number;
  status: string;
  tier?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export async function listCandidatesByPush(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RegressionCandidateRow[]> {
  return database.all<RegressionCandidateRow>(
    `SELECT * FROM regression_candidates WHERE push_id = ?`,
    [pushId],
  );
}

export async function deletePendingCandidate(
  pushId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM regression_candidates WHERE push_id = ? AND case_id = ? AND status = 'pending'`,
    [pushId, caseId],
  );
  return result.changes;
}

export async function updateCandidateAnalysis(
  input: {
    candidateId: number;
    reasonType: string;
    reasonsJson: string;
    score: number;
    tier: string;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    UPDATE regression_candidates
    SET reason_type = ?, reasons_json = ?, score = ?, tier = ?, updated_at = ?
    WHERE id = ?
  `, [input.reasonType, input.reasonsJson, input.score, input.tier, input.updatedAt, input.candidateId]);
  return result.changes;
}

export async function insertCandidate(
  input: {
    projectId: number;
    repositoryId: number;
    pushId: number;
    caseId: number;
    reasonType: string;
    reasonsJson: string;
    score: number;
    tier: string;
    createdAt: string;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO regression_candidates (project_id, repository_id, push_id, case_id, reason_type, reasons_json, score, tier, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
  `, [
    input.projectId,
    input.repositoryId,
    input.pushId,
    input.caseId,
    input.reasonType,
    input.reasonsJson,
    input.score,
    input.tier,
    input.createdAt,
    input.updatedAt,
  ]);
  return result.lastInsertRowid;
}

export async function countPendingCandidates(
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM regression_candidates WHERE push_id = ? AND status = 'pending'`,
    [pushId],
  );
  return Number(row?.n || 0);
}

/* ---------------- 回归批次 ---------------- */

export interface ActiveCaseRow {
  id: number;
  [key: string]: unknown;
}

export async function listActiveCaseRowsByIds(
  projectId: number,
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<ActiveCaseRow[]> {
  const ids = uniquePositiveIds(caseIds);
  if (!ids.length) return [];
  return database.all<ActiveCaseRow>(`
    SELECT c.* FROM cases c
    WHERE c.project_id = ? AND c.deleted_at IS NULL AND c.status = 'active'
      AND c.id IN (${placeholders(ids.length)})
  `, [projectId, ...ids]);
}

export async function listCaseRowsByIds(
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<ActiveCaseRow[]> {
  const ids = uniquePositiveIds(caseIds);
  if (!ids.length) return [];
  return database.all<ActiveCaseRow>(
    `SELECT c.* FROM cases c WHERE c.id IN (${placeholders(ids.length)})`,
    ids,
  );
}

export interface CandidateReasonRow {
  push_id: number;
  case_id: number;
  reason_type: string;
  reasons_json: string;
}

export async function listCandidateReasonRows(
  pushIds: number[],
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<CandidateReasonRow[]> {
  const pushes = uniquePositiveIds(pushIds);
  const cases = uniquePositiveIds(caseIds);
  if (!pushes.length || !cases.length) return [];
  return database.all<CandidateReasonRow>(`
    SELECT push_id, case_id, reason_type, reasons_json
    FROM regression_candidates
    WHERE push_id IN (${placeholders(pushes.length)})
      AND case_id IN (${placeholders(cases.length)})
  `, [...pushes, ...cases]);
}

export async function insertRegressionBatch(
  input: {
    projectId: number;
    versionId: number;
    roundId: number;
    name: string;
    pushCount: number;
    caseCount: number;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO regression_batches (project_id, version_id, round_id, name, push_count, case_count, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [input.projectId, input.versionId, input.roundId, input.name, input.pushCount, input.caseCount, input.createdByUserId]);
  return result.lastInsertRowid;
}

export async function insertBatchPushIgnore(
  batchId: number,
  pushId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO regression_batch_pushes (batch_id, push_id) VALUES (?, ?)`,
    [batchId, pushId],
  );
}

export async function upsertBatchCase(
  input: { batchId: number; caseId: number; reasonType: string; reason: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    INSERT OR REPLACE INTO regression_batch_cases (batch_id, case_id, reason_type, reason) VALUES (?, ?, ?, ?)
  `, [input.batchId, input.caseId, input.reasonType, input.reason]);
}

export async function markCandidatesAccepted(
  pushIds: number[],
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const pushes = uniquePositiveIds(pushIds);
  const cases = uniquePositiveIds(caseIds);
  if (!pushes.length || !cases.length) return 0;
  const result = await database.run(`
    UPDATE regression_candidates SET status = 'accepted', updated_at = datetime('now', 'localtime')
    WHERE status = 'pending'
      AND push_id IN (${placeholders(pushes.length)})
      AND case_id IN (${placeholders(cases.length)})
  `, [...pushes, ...cases]);
  return result.changes;
}

export interface AggregatedCandidate {
  case_id: number;
  external_id: string | null;
  title: string;
  module_name: string | null;
  priority: string;
  status: 'pending' | 'accepted';
  tier: 'must' | 'optional';
  score: number;
  push_count: number;
  reasons: Array<{ type: string; reason: string; score: number }>;
}

interface AggregatedCandidateRow {
  push_id: number;
  case_id: number;
  status: string;
  score: number;
  tier: string;
  reasons_json: string;
  external_id: string | null;
  title: string;
  priority: string;
  module_name: string | null;
}

/**
 * 跨推送汇总候选（批量创建的读模型）：同一用例合并全部命中理由、取最高分、
 * 统计来源推送数；只含生效用例，被人工拒绝的候选不在此出现。
 */
export async function aggregateCandidatesByPushes(
  projectId: number,
  pushIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; candidates: AggregatedCandidate[] }> {
  const pushes = uniquePositiveIds(pushIds);
  if (!pushes.length) return { total: 0, candidates: [] };
  const rows = await database.all<AggregatedCandidateRow>(`
    SELECT rc.push_id, rc.case_id, rc.status, rc.score, rc.tier, rc.reasons_json,
      c.external_id, c.title, c.priority,
      COALESCE(m3.name, m2.name, m1.name) AS module_name
    FROM regression_candidates rc
    JOIN cases c ON c.id = rc.case_id AND c.deleted_at IS NULL AND c.status = 'active'
    LEFT JOIN modules m1 ON m1.id = c.module_id
    LEFT JOIN modules m2 ON m2.id = m1.parent_id
    LEFT JOIN modules m3 ON m3.id = m2.parent_id
    WHERE rc.project_id = ? AND rc.status IN ('pending', 'accepted')
      AND rc.push_id IN (${placeholders(pushes.length)})
  `, [projectId, ...pushes]);

  interface Entry extends AggregatedCandidate { reasonKeys: Set<string> }
  const byCase = new Map<number, Entry>();
  for (const row of rows) {
    const caseId = Number(row.case_id);
    let entry = byCase.get(caseId);
    if (!entry) {
      entry = {
        case_id: caseId,
        external_id: row.external_id ?? null,
        title: String(row.title || ''),
        module_name: row.module_name ?? null,
        priority: String(row.priority || ''),
        status: 'pending',
        tier: 'optional',
        score: 0,
        push_count: 0,
        reasons: [],
        reasonKeys: new Set<string>(),
      };
      byCase.set(caseId, entry);
    }
    entry.push_count += 1;
    if (row.status === 'accepted') entry.status = 'accepted';
    if (row.tier === 'must') entry.tier = 'must';
    entry.score = Math.max(entry.score, Number(row.score) || 0);
    let reasons: any[] = [];
    try {
      reasons = JSON.parse(String(row.reasons_json || '[]'));
    } catch {
      reasons = [];
    }
    for (const reason of Array.isArray(reasons) ? reasons : []) {
      if (entry.reasons.length >= 10) break;
      const key = `${reason.type}|${reason.reason}`;
      if (entry.reasonKeys.has(key)) continue;
      entry.reasonKeys.add(key);
      entry.reasons.push({ type: String(reason.type || ''), reason: String(reason.reason || ''), score: Number(reason.score) || 0 });
    }
  }
  const priorityRank: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
  const candidates: AggregatedCandidate[] = [...byCase.values()]
    .map(({ reasonKeys, ...rest }) => rest)
    .sort((a, b) =>
      Number(b.tier === 'must') - Number(a.tier === 'must')
      || b.score - a.score
      || (priorityRank[a.priority] ?? 9) - (priorityRank[b.priority] ?? 9)
      || b.push_count - a.push_count
      || a.case_id - b.case_id
    );
  return { total: candidates.length, candidates };
}

export interface RegressionBatchRow {
  id: number;
  project_id: number;
  version_id: number;
  version_name: string;
  round_id: number;
  round_name: string;
  round_status: string;
  name: string;
  push_count: number;
  case_count: number;
  created_by_user_id: number | null;
  created_by_name: string | null;
  created_at: string;
  executed_count: number;
  passed_count: number;
  failed_count: number;
}

/** 批次列表：执行进度按轮次最新执行记录口径统计。 */
export async function listRegressionBatchRows(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<RegressionBatchRow[]> {
  return database.all<RegressionBatchRow>(`
    SELECT b.*, v.name AS version_name, r.name AS round_name, r.status AS round_status,
      u.display_name AS created_by_name,
      (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = b.round_id AND er.result <> 'unexecuted'
        AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS executed_count,
      (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = b.round_id AND er.result = 'passed'
        AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS passed_count,
      (SELECT COUNT(*) FROM exec_records er WHERE er.round_id = b.round_id AND er.result = 'failed'
        AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id)) AS failed_count
    FROM regression_batches b
    JOIN versions v ON v.id = b.version_id
    JOIN rounds r ON r.id = b.round_id
    LEFT JOIN users u ON u.id = b.created_by_user_id
    WHERE b.project_id = ?
    ORDER BY b.id DESC
    LIMIT ?
  `, [projectId, limit]);
}

/* ---------------- 核心回归定时批次 ---------------- */

export async function listCoreRegressionProjects(
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; name: string }>> {
  return database.all<{ id: number; name: string }>(`
    SELECT p.id, p.name FROM projects p
    WHERE p.status = 'active' AND EXISTS (
      SELECT 1 FROM cases c WHERE c.project_id = p.id AND c.deleted_at IS NULL AND c.status = 'active'
        AND (c.priority IN ('P0','P1') OR LOWER(c.tags) LIKE '%"regression"%' OR c.tags LIKE '%"回归"%'
          OR EXISTS (SELECT 1 FROM exec_records er WHERE er.case_id = c.id AND er.result = 'failed'
            AND er.executed_at >= datetime('now', '-30 days', 'localtime')))
    )
  `);
}

export async function findLatestProjectVersionRow(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; name: string } | undefined> {
  return database.get<{ id: number; name: string }>(`
    SELECT id, name FROM versions WHERE project_id = ? AND status != 'archived' ORDER BY id DESC LIMIT 1
  `, [projectId]);
}

export async function listProjectExecutionRecipientIds(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ user_id: number }>(`
    SELECT DISTINCT pm.user_id FROM project_members pm
    JOIN roles r ON r.id = pm.role_id AND r.enabled = 1
    JOIN role_permissions rp ON rp.role_id = pm.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE pm.project_id = ? AND p.code IN ('execution.read', 'execution.write') LIMIT 50
  `, [projectId]);
  return rows.map((row) => Number(row.user_id));
}

/* ---------------- 批次自动化 ---------------- */

export interface BatchScenarioRow {
  scenario_id: number;
  name: string;
  format: string;
  case_title: string;
}

export interface BatchScenarioSummary {
  case_count: number;
  scenario_count: number;
  scenarios: BatchScenarioRow[];
  executable: boolean;
  missing_environment: boolean;
}

const BATCH_PROJECT_ID_SQL = `SELECT project_id FROM regression_batches WHERE id = ?`;

export async function findBatchProjectId(
  batchId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(BATCH_PROJECT_ID_SQL, [batchId]);
}

/** 批次内可自动执行的场景清单：active 场景且存在最新可执行版本。 */
export async function findBatchScenarioSummary(
  batchId: number,
  database: AsyncQueryable = asyncDb,
): Promise<BatchScenarioSummary | undefined> {
  const batch = await findBatchProjectId(batchId, database);
  if (!batch) return undefined;
  const projectId = Number(batch.project_id);
  const rows = await database.all<BatchScenarioRow>(`
    SELECT s.id AS scenario_id, s.name, s.format, MAX(c.title) AS case_title
    FROM regression_batch_cases bc
    JOIN cases c ON c.id = bc.case_id AND c.deleted_at IS NULL
    JOIN automation_case_links l ON l.case_id = c.id
    JOIN automation_scenarios s ON s.id = l.scenario_id AND s.project_id = ? AND s.status = 'active'
    WHERE bc.batch_id = ?
      AND EXISTS (SELECT 1 FROM automation_scenario_revisions r WHERE r.scenario_id = s.id)
    GROUP BY s.id ORDER BY s.id
  `, [projectId, batchId]);
  const environment = await database.get<{ id: number }>(`
    SELECT id FROM automation_environments WHERE project_id = ? AND base_url <> '' ORDER BY id LIMIT 1
  `, [projectId]);
  const caseCountRow = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM regression_batch_cases WHERE batch_id = ?`,
    [batchId],
  );
  return {
    case_count: Number(caseCountRow?.n || 0),
    scenario_count: rows.length,
    scenarios: rows,
    executable: rows.length > 0 && Boolean(environment),
    missing_environment: rows.length > 0 && !environment,
  };
}
