/**
 * 执行轮次数据访问：轮次、轮内用例、轮内执行状态与准出评估所需聚合的全部 SQL 与行映射。
 * 异步函数末参可注入 AsyncQueryable，便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface RoundPlanPatch {
  phase_type?: string | null;
  goal?: string | null;
  start_at?: string | null;
  end_at?: string | null;
  exit_criteria?: string | null;
}

export interface RoundInsertInput {
  versionId: number;
  name: string;
  createdBy: string;
  scopeEndpoints: number[];
  phaseType: string | null;
  goal: string | null;
  startAt: string | null;
  endAt: string | null;
  exitCriteria: string | null;
  scopeSource: string;
}

export interface RoundScheduleRow {
  round_id: number;
  version_id: number;
  name: string;
  end_at: string;
  version_name: string;
  project_id: number;
  created_by_user_id: number;
}

export async function findRoundScopeRow(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ scope_endpoints?: string } | undefined> {
  return database.get<{ scope_endpoints?: string }>(`SELECT scope_endpoints FROM rounds WHERE id = ?`, [roundId]);
}

/** 准出评估：轮次关联的开放缺陷按优先级计数（执行记录关联 + 轮内实例关联，排除软删）。 */
export async function listOpenDefectCountsByRound(
  roundId: number,
  statuses: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ priority: string; n: number }>> {
  return database.all<{ priority: string; n: number }>(`
    SELECT d.priority, COUNT(DISTINCT d.id) AS n
    FROM defects d
    WHERE d.deleted_at IS NULL
      AND d.status IN (${statuses.map(() => '?').join(',')})
      AND d.id IN (
        SELECT der.defect_id FROM defect_exec_records der
        JOIN exec_records er ON er.id = der.exec_record_id
        WHERE er.round_id = ?
        UNION
        SELECT rce.defect_id FROM round_case_execution rce
        WHERE rce.round_id = ? AND rce.defect_id IS NOT NULL
      )
    GROUP BY d.priority
  `, [...statuses, roundId, roundId]);
}

/** 准出评估：轮内用例直挂需求点的覆盖口径（信息性指标，不计闸）。 */
export async function getRoundRequirementPointCoverage(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(`
    SELECT
      COUNT(DISTINCT c.requirement_point_id) AS total,
      COUNT(DISTINCT CASE WHEN rce.result IS NOT NULL AND rce.result <> 'unexecuted' THEN c.requirement_point_id END) AS executed
    FROM round_cases rc
    JOIN cases c ON c.id = rc.case_id AND c.requirement_point_id IS NOT NULL
    LEFT JOIN round_case_execution rce ON rce.round_id = rc.round_id AND rce.case_id = rc.case_id
    WHERE rc.round_id = ?
  `, [roundId]);
}

export async function countRoundsByVersion(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(`SELECT COUNT(*) AS n FROM rounds WHERE version_id = ?`, [versionId]);
  return Number(row?.n || 0);
}

export async function insertRound(
  input: RoundInsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO rounds (version_id, name, created_by, scope_endpoints, phase_type, goal, start_at, end_at, exit_criteria, scope_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.versionId,
      input.name,
      input.createdBy,
      JSON.stringify(input.scopeEndpoints),
      input.phaseType,
      input.goal,
      input.startAt,
      input.endAt,
      input.exitCriteria,
      input.scopeSource,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function findMaxRoundCaseSort(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ s: number }>(
    `SELECT COALESCE(MAX(sort), -1) AS s FROM round_cases WHERE round_id = ?`,
    [roundId],
  );
  return Number(row?.s ?? -1);
}

export async function insertRoundCaseIgnore(
  roundId: number,
  caseId: number,
  sort: number,
  snapshot: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO round_cases (round_id, case_id, sort, snapshot) VALUES (?, ?, ?, ?)`,
    [roundId, caseId, sort, snapshot],
  );
}

export async function insertRoundCaseExecutionIgnore(
  roundId: number,
  caseId: number,
  endpointId: number | null,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO round_case_execution (round_id, case_id, endpoint_id, result, source, updated_at)
     VALUES (?, ?, ?, 'unexecuted', 'manual', ?)`,
    [roundId, caseId, endpointId, updatedAt],
  );
}

/** 批量写的行数上限：SQLite 绑定变量上限 999/32766，MySQL 单语句包大小，200 行下都安全。 */
export const ROUND_BATCH_ROWS = 200;

export interface RoundCaseBatchRow {
  roundId: number;
  caseId: number;
  sort: number;
  snapshot: string;
}

/**
 * 批量插入轮内用例（INSERT OR IGNORE）。
 * 远程 MySQL 下逐行插入是一次一往返：355 用例曾放大到 1000+ 次串行网络往返，
 * 服务端一旦被抢占就撞上前端 30s 超时。批量后整轮只需 1-2 条语句。
 */
export async function insertRoundCaseBatch(
  rows: RoundCaseBatchRow[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += ROUND_BATCH_ROWS) {
    const chunk = rows.slice(offset, offset + ROUND_BATCH_ROWS);
    const placeholders = chunk.map(() => '(?, ?, ?, ?)').join(', ');
    await database.run(
      `INSERT OR IGNORE INTO round_cases (round_id, case_id, sort, snapshot) VALUES ${placeholders}`,
      chunk.flatMap((row) => [row.roundId, row.caseId, row.sort, row.snapshot]),
    );
  }
}

export interface RoundCaseExecutionBatchRow {
  roundId: number;
  caseId: number;
  endpointId: number | null;
  updatedAt: string;
}

/** 批量初始化轮内按端实例状态（INSERT OR IGNORE），语义同 insertRoundCaseExecutionIgnore。 */
export async function insertRoundCaseExecutionBatch(
  rows: RoundCaseExecutionBatchRow[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += ROUND_BATCH_ROWS) {
    const chunk = rows.slice(offset, offset + ROUND_BATCH_ROWS);
    const placeholders = chunk.map(() => "(?, ?, ?, 'unexecuted', 'manual', ?)").join(', ');
    await database.run(
      `INSERT OR IGNORE INTO round_case_execution (round_id, case_id, endpoint_id, result, source, updated_at)
       VALUES ${placeholders}`,
      chunk.flatMap((row) => [row.roundId, row.caseId, row.endpointId, row.updatedAt]),
    );
  }
}

/**
 * 版本行锁（仅 MySQL 需要）：创建轮次前锁住版本行，串行化同版本的并发创建。
 * SQLite 的事务队列本身串行，不需要也不会识别 FOR UPDATE。
 */
export async function lockVersionRowForRound(versionId: number, database: AsyncQueryable): Promise<void> {
  await database.get('SELECT id FROM versions WHERE id = ? FOR UPDATE', [versionId]);
}

export async function listVersionCasesForRound(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT c.* FROM version_cases vc JOIN cases c ON c.id = vc.case_id WHERE vc.version_id = ? AND c.deleted_at IS NULL ORDER BY vc.id`,
    [versionId],
  );
}

const RUNNING_VERSION_ROUND_SQL =
  `SELECT id FROM rounds WHERE version_id = ? AND status = 'running' AND COALESCE(scope_source, 'version') = 'version'`;

/** 同版本进行中的版本范围轮次（回归批次冻结范围不参与冲突判定）。 */
export async function findRunningVersionRound(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(RUNNING_VERSION_ROUND_SQL, [versionId]);
}

export async function listRunningRoundIdsByVersion(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number }>> {
  return database.all<{ id: number }>(RUNNING_VERSION_ROUND_SQL, [versionId]);
}

export async function listRoundCaseIds(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ case_id: number }>> {
  return database.all<{ case_id: number }>(
    `SELECT DISTINCT case_id FROM round_cases WHERE round_id = ?`,
    [roundId],
  );
}

export async function countExecutedRoundCaseInstances(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM round_case_execution WHERE round_id = ? AND case_id = ? AND result <> 'unexecuted'`,
    [roundId, caseId],
  );
  return Number(row?.n || 0);
}

export async function listRoundCaseExecutionEndpoints(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ endpoint_id: number | null }>> {
  return database.all<{ endpoint_id: number | null }>(
    `SELECT endpoint_id FROM round_case_execution WHERE round_id = ? AND case_id = ?`,
    [roundId, caseId],
  );
}

export async function deleteRoundCaseExecutionByEndpoint(
  roundId: number,
  caseId: number,
  endpointId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
  // NULL 安全比较用 COALESCE：MySQL 不支持 `col IS ?`。
    `DELETE FROM round_case_execution WHERE round_id = ? AND case_id = ? AND COALESCE(endpoint_id, 0) = COALESCE(?, 0)`,
    [roundId, caseId, endpointId],
  );
}

export async function deleteRoundCasesByCase(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM round_cases WHERE round_id = ? AND case_id = ?`, [roundId, caseId]);
}

export async function deleteRoundCaseExecutions(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM round_case_execution WHERE round_id = ? AND case_id = ?`, [roundId, caseId]);
}

export async function findUnsplitExecutedInstance(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(
    `SELECT * FROM round_case_execution WHERE round_id = ? AND case_id = ? AND endpoint_id IS NULL AND result <> 'unexecuted'`,
    [roundId, caseId],
  );
}

export async function findRoundCaseExecutionByEndpoint(
  roundId: number,
  caseId: number,
  endpointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(
    `SELECT * FROM round_case_execution WHERE round_id = ? AND case_id = ? AND endpoint_id = ?`,
    [roundId, caseId, endpointId],
  );
}

export async function deleteRoundCaseExecutionById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM round_case_execution WHERE id = ?`, [id]);
}

export async function updateRoundCaseExecutionFromOrphan(
  existingId: number,
  orphan: any,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE round_case_execution SET result = ?, source = ?, executor_user_id = ?, actual_result = ?, reason = ?, defect_id = ?, latest_record_id = ?, version_no = version_no + 1, updated_at = ? WHERE id = ?`,
    [orphan.result, orphan.source, orphan.executor_user_id, orphan.actual_result, orphan.reason, orphan.defect_id, orphan.latest_record_id, updatedAt, existingId],
  );
}

export async function moveRoundCaseExecutionEndpoint(
  id: number,
  endpointId: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE round_case_execution SET endpoint_id = ?, version_no = version_no + 1, updated_at = ? WHERE id = ?`,
    [endpointId, updatedAt, id],
  );
}

export async function moveExecRecordEndpoint(
  roundId: number,
  caseId: number,
  endpointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE exec_records SET endpoint_id = ? WHERE round_id = ? AND case_id = ? AND endpoint_id IS NULL`,
    [endpointId, roundId, caseId],
  );
}

const ROUND_PLAN_COLUMNS: Array<keyof RoundPlanPatch> = ['phase_type', 'goal', 'start_at', 'end_at', 'exit_criteria'];

export async function updateRoundPlanFields(
  roundId: number,
  patch: RoundPlanPatch,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const columns = ROUND_PLAN_COLUMNS.filter((column) => patch[column] !== undefined);
  if (!columns.length) return;
  const updates = columns.map((column) => `${column} = ?`).join(', ');
  await database.run(
    `UPDATE rounds SET ${updates} WHERE id = ?`,
    [...columns.map((column) => patch[column] ?? null), roundId],
  );
}

export async function updateRoundStatus(
  roundId: number,
  status: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`UPDATE rounds SET status = ? WHERE id = ?`, [status, roundId]);
  return result.changes;
}

export async function closeRound(
  roundId: number,
  status: string,
  closeReason: string | null,
  closedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE rounds SET status = ?, close_reason = ?, closed_at = ? WHERE id = ?`,
    [status, closeReason, closedAt, roundId],
  );
}

/** 时间盒提醒：进行中且设置了计划结束日期、版本有创建者的轮次。 */
export async function listRunningRoundSchedules(
  database: AsyncQueryable = asyncDb,
): Promise<RoundScheduleRow[]> {
  return database.all<RoundScheduleRow>(`
    SELECT r.id AS round_id, r.version_id, r.name, r.end_at, v.name AS version_name, v.project_id, v.created_by_user_id
    FROM rounds r
    JOIN versions v ON v.id = r.version_id
    WHERE r.status = 'running' AND r.end_at IS NOT NULL AND v.created_by_user_id IS NOT NULL
  `);
}

/** 时间盒提醒去重：同一（用户, 类型, 标题）在 since 之后已提醒过。 */
export async function hasRoundReminderNotification(
  userId: number,
  type: string,
  title: string,
  since: string,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  const row = await database.get(
    `SELECT 1 FROM notifications
     WHERE user_id = ? AND type = ? AND title = ? AND substr(created_at, 1, 10) >= ?
     LIMIT 1`,
    [userId, type, title, since],
  );
  return Boolean(row);
}
