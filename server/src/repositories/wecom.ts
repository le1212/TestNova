/** 企业微信机器人数据访问：机器人、项目范围与出站水位；只含 SQL 与行映射。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { cutoffFromSqliteModifier } from '../db/time.js';

export interface WecomRobotRow {
  id: number;
  name: string;
  webhook_url: string;
  scope: string;
  project_id: number | null;
  enabled: number;
  created_at: string;
  updated_at: string;
  project_name?: string | null;
  multi_names?: string | null;
}

export interface WecomRobotRef {
  id: number;
  name: string;
  webhook_url: string;
  enabled: number;
  project_id: number | null;
}

export async function listRobots(database: AsyncQueryable = asyncDb): Promise<WecomRobotRow[]> {
  return database.all<WecomRobotRow>(`
    SELECT r.id, r.name, r.webhook_url, r.scope, r.project_id, r.enabled, r.created_at, r.updated_at,
           p.name AS project_name,
           (SELECT GROUP_CONCAT(p2.name, '、') FROM wecom_robot_projects rp JOIN projects p2 ON p2.id = rp.project_id WHERE rp.robot_id = r.id) AS multi_names
    FROM wecom_robots r
    LEFT JOIN projects p ON p.id = r.project_id
    ORDER BY r.id
  `);
}

export async function findRobotById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<WecomRobotRef | undefined> {
  return database.get<WecomRobotRef>(
    `SELECT id, name, webhook_url, enabled, project_id FROM wecom_robots WHERE id = ?`,
    [id],
  );
}

export async function findRobotForTest(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; name: string; webhook_url: string } | undefined> {
  return database.get<{ id: number; name: string; webhook_url: string }>(
    `SELECT id, name, webhook_url FROM wecom_robots WHERE id = ?`,
    [id],
  );
}

export { findProjectsByIds } from '../modules/projects/index.js';

export async function insertRobot(
  input: { name: string; webhookUrl: string; scope: string; projectId: number | null },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO wecom_robots (name, webhook_url, scope, project_id, enabled, from_event_id, updated_at)
    VALUES (?, ?, ?, ?, 1, (SELECT IFNULL(MAX(id), 0) FROM wecom_events), datetime('now','localtime'))
  `, [input.name, input.webhookUrl, input.scope, input.projectId]);
  return result.lastInsertRowid;
}

export async function insertRobotProject(
  robotId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT OR IGNORE INTO wecom_robot_projects (robot_id, project_id) VALUES (?, ?)`, [robotId, projectId]);
}

export async function deleteRobotProjects(robotId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM wecom_robot_projects WHERE robot_id = ?`, [robotId]);
}

export async function updateRobotScope(
  robotId: number,
  scope: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE wecom_robots SET scope = ? WHERE id = ?`, [scope, robotId]);
}

export async function updateRobot(
  input: {
    id: number;
    name: string;
    webhookUrl: string;
    enabled: number;
    projectId: number | null;
    reopened: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    UPDATE wecom_robots
    SET name = ?, webhook_url = ?, enabled = ?, project_id = ?,
        from_event_id = CASE WHEN ? = 1 THEN (SELECT IFNULL(MAX(id), 0) FROM wecom_events) ELSE from_event_id END,
        updated_at = datetime('now','localtime')
    WHERE id = ?
  `, [input.name, input.webhookUrl, input.enabled, input.projectId, input.reopened, input.id]);
}

export async function deleteRobot(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM wecom_robots WHERE id = ?`, [id]);
  return result.changes;
}

/* ---------- 出站事件与 outbox ---------- */

export interface WecomOutboxRow {
  id: number;
  robot_id: number;
  webhook_url: string;
  attempts: number;
  project_name: string | null;
  type: string;
  title: string;
  content: string;
  defect_id: number | null;
  case_id: number | null;
}

/** 把各机器人水位之后的事件物化为投递行；返回本次插入行数。 */
export async function insertPendingWecomOutbox(
  batchSize: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT OR IGNORE INTO wecom_outbox (event_id, project_id, robot_id)
    SELECT e.id, e.project_id, r.id
    FROM wecom_events e
    JOIN wecom_robots r
      ON r.enabled = 1 AND e.id > r.from_event_id
     AND (r.scope = 'all' OR r.project_id = e.project_id
          OR EXISTS (SELECT 1 FROM wecom_robot_projects rp WHERE rp.robot_id = r.id AND rp.project_id = e.project_id))
    LEFT JOIN wecom_outbox o ON o.event_id = e.id AND o.robot_id = r.id
    WHERE o.id IS NULL
    ORDER BY e.id
    LIMIT ?
  `, [batchSize]);
  return result.changes;
}

/** 清理保留期外、且没有待投递行的事件；返回删除行数。 */
export async function pruneWecomEvents(
  retentionDays: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    DELETE FROM wecom_events
    WHERE created_at < ?
      AND NOT EXISTS (SELECT 1 FROM wecom_outbox o WHERE o.event_id = wecom_events.id AND o.status = 'pending')
  `, [cutoffFromSqliteModifier(`-${retentionDays} days`)]);
  return result.changes;
}

export async function listPendingWecomOutbox(
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<WecomOutboxRow[]> {
  return database.all<WecomOutboxRow>(`
    SELECT o.id, o.robot_id, o.attempts, r.webhook_url,
           e.type, e.title, e.content, e.defect_id, e.case_id,
           p.name AS project_name
    FROM wecom_outbox o
    JOIN wecom_events e ON e.id = o.event_id
    JOIN wecom_robots r ON r.id = o.robot_id
    LEFT JOIN projects p ON p.id = o.project_id
    WHERE o.status = 'pending'
      AND (o.next_retry_at IS NULL OR o.next_retry_at <= datetime('now','localtime'))
    ORDER BY o.id
    LIMIT ?
  `, [limit]);
}

export async function markWecomOutboxSent(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE wecom_outbox SET status = 'sent', sent_at = datetime('now','localtime'), last_error = '' WHERE id = ?`, [id]);
}

export async function markWecomOutboxFailed(
  input: { id: number; attempts: number; status: 'pending' | 'failed'; lastError: string; nextRetryAt: string | null },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE wecom_outbox SET attempts = ?, status = ?, last_error = ?, next_retry_at = ? WHERE id = ?`, [
    input.attempts,
    input.status,
    input.lastError,
    input.nextRetryAt,
    input.id,
  ]);
}

export interface WecomOutboxStatusCount {
  status: string;
  count: number;
}

export async function countWecomOutboxByStatus(
  database: AsyncQueryable = asyncDb,
): Promise<WecomOutboxStatusCount[]> {
  return database.all<WecomOutboxStatusCount>(`SELECT status, COUNT(*) AS count FROM wecom_outbox GROUP BY status`);
}
