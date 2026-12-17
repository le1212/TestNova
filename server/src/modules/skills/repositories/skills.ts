/**
 * Skills 域数据访问：只允许出现 SQL 与行映射，不含业务规则与 HTTP 语义。
 * 所有函数接收可选 AsyncQueryable，便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

/** 路由 id 参数按原样透传时可能是字符串（历史行为：非数字 id 匹配不到任何行）。 */
export type SkillId = number | string;

export interface SkillRow {
  id: number;
  name: string;
  description: string | null;
  content: string;
  scope: string;
  project_id: number | null;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export interface SkillFileSummaryRow {
  skill_id: number;
  path: string;
  size: number;
  content_type: string;
}

export interface SkillFileListRow {
  path: string;
  content_type: string;
  size: number;
  updated_at: string;
}

export interface SkillFileDetailRow {
  path: string;
  content: string;
  content_type: string;
  size: number;
}

export interface InsertSkillInput {
  name: string;
  description: string;
  content: string;
  scope: string;
  projectId: number | null;
  enabled: number;
}

export interface UpdateSkillInput {
  name: string;
  description: string;
  content: string;
  scope: string;
  projectId: number | null;
  enabled: number;
  updatedAt: string;
}

export interface InsertSkillFileInput {
  path: string;
  content: string;
  contentType: string;
  size: number;
}

const SKILL_COLUMNS = 'id, name, description, content, scope, project_id, enabled, created_at, updated_at';

/** 项目维度列表包含全局技能；projectId 为 null 时返回全部。 */
export async function listSkills(
  projectId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<SkillRow[]> {
  return projectId === null
    ? database.all<SkillRow>(`SELECT ${SKILL_COLUMNS} FROM skills ORDER BY id DESC`)
    : database.all<SkillRow>(
      `SELECT ${SKILL_COLUMNS} FROM skills WHERE scope = 'global' OR project_id = ? ORDER BY id DESC`,
      [projectId],
    );
}

export async function findSkillById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<SkillRow | undefined> {
  return database.get<SkillRow>(`SELECT ${SKILL_COLUMNS} FROM skills WHERE id = ?`, [id]);
}

export async function insertSkill(
  input: InsertSkillInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO skills(name, description, content, scope, project_id, enabled) VALUES (?, ?, ?, ?, ?, ?)`,
    [input.name, input.description, input.content, input.scope, input.projectId, input.enabled],
  );
  return result.lastInsertRowid;
}

export async function updateSkill(
  id: SkillId,
  input: UpdateSkillInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE skills SET name = ?, description = ?, content = ?, scope = ?, project_id = ?, enabled = ?, updated_at = ? WHERE id = ?`,
    [input.name, input.description, input.content, input.scope, input.projectId, input.enabled, input.updatedAt, id],
  );
  return result.changes;
}

export async function deleteSkill(id: SkillId, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM skills WHERE id = ?`, [id]);
  return result.changes;
}

/** 批量读取多个技能的文件清单，供列表序列化一次查询完成。 */
export async function listSkillFilesBySkillIds(
  skillIds: SkillId[],
  database: AsyncQueryable = asyncDb,
): Promise<SkillFileSummaryRow[]> {
  if (!skillIds.length) return [];
  const placeholders = skillIds.map(() => '?').join(',');
  return database.all<SkillFileSummaryRow>(
    `SELECT skill_id, path, size, content_type FROM skill_files WHERE skill_id IN (${placeholders}) ORDER BY path`,
    skillIds,
  );
}

export async function insertSkillFile(
  skillId: SkillId,
  input: InsertSkillFileInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO skill_files (skill_id, path, content, content_type, size) VALUES (?, ?, ?, ?, ?)`,
    [skillId, input.path, input.content, input.contentType, input.size],
  );
}

/** 同技能同路径存在时覆盖内容与大小，保留原 content_type（与历史行为一致）。 */
export async function upsertSkillFile(
  skillId: SkillId,
  input: InsertSkillFileInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO skill_files (skill_id, path, content, content_type, size) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(skill_id, path) DO UPDATE SET content = excluded.content, size = excluded.size, updated_at = datetime('now','localtime')`,
    [skillId, input.path, input.content, input.contentType, input.size],
  );
}

export async function listSkillFiles(
  skillId: SkillId,
  database: AsyncQueryable = asyncDb,
): Promise<SkillFileListRow[]> {
  return database.all<SkillFileListRow>(
    `SELECT path, content_type, size, updated_at FROM skill_files WHERE skill_id = ? ORDER BY path`,
    [skillId],
  );
}

export async function findSkillFile(
  skillId: SkillId,
  path: string,
  database: AsyncQueryable = asyncDb,
): Promise<SkillFileDetailRow | undefined> {
  return database.get<SkillFileDetailRow>(
    `SELECT path, content, content_type, size FROM skill_files WHERE skill_id = ? AND path = ?`,
    [skillId, path],
  );
}
