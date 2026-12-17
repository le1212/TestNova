/** 接口测试用例/文件夹/历史/环境变量用例编排。 */
import { asyncDb, now } from '../../../db.js';
import { logAudit } from '../../platform/public.js';
import { decryptVariables } from '../../automation/public.js';
import { findEnvironmentByName } from '../../automation/index.js';
import {
  deleteApiCaseFolderRegistryPath,
  deleteApiHistoryRow,
  deleteApiTestCaseRow,
  findApiHistoryRow,
  insertApiCaseFolder,
  listApiCaseFolderNames,
  listApiHistoryRows,
  listApiTestCaseRows,
  renameApiCaseFolderRegistryPath,
  renameApiCasesFolderPath,
} from '../repositories/cases.js';
import { importPostmanFiles } from './postman.js';

interface HeaderItem {
  key: string;
  value: string;
  enabled?: boolean;
}

function parseCaseRow(r: any) {
  let headers: HeaderItem[] = [];
  let assertions: unknown[] = [];
  try {
    headers = JSON.parse(r.headers || '[]');
  } catch {}
  try {
    const parsed = JSON.parse(r.assertions || '[]');
    assertions = Array.isArray(parsed) ? parsed : [];
  } catch {}
  return {
    id: r.id,
    project_id: r.project_id,
    name: r.name,
    method: r.method,
    url: r.url,
    folder: r.folder || '',
    headers,
    body: r.body || '',
    body_type: r.body_type || 'none',
    assertions,
    scripts: r.scripts || '',
    description: r.description || '',
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export async function listApiTestCases(projectId: number, keyword: string) {
  const rows = await listApiTestCaseRows(projectId, keyword);
  return rows.map(parseCaseRow);
}

export async function deleteApiTestCase(id: number, actorName: string): Promise<void> {
  await deleteApiTestCaseRow(id);
  logAudit(actorName, 'api_case_delete', `case:${id}`, '删除接口用例');
}

export async function listApiTestFolders(projectId: number): Promise<string[]> {
  return listApiCaseFolderNames(projectId);
}

export async function createApiTestFolder(projectId: number, folder: string): Promise<void> {
  await insertApiCaseFolder(projectId, folder);
}

/** 文件夹重命名/移动（to 为空 = 收回集合根）：用例与注册表中的自身及子路径一并更新。 */
export async function renameApiTestFolder(projectId: number, from: string, to: string): Promise<void> {
  const suffixStart = from.length + 1;
  const likePattern = `${from}/%`;
  await asyncDb.tx(async (tx) => {
    await renameApiCasesFolderPath({ projectId, from, to, suffixStart, likePattern, updatedAt: now() }, tx);
    await renameApiCaseFolderRegistryPath({ projectId, from, to, suffixStart, likePattern }, tx);
    if (to) {
      await insertApiCaseFolder(projectId, to, tx);
    } else {
      await deleteApiCaseFolderRegistryPath(projectId, from, likePattern, tx);
    }
  });
}

export async function listApiTestHistory(projectId: number, caseId: number) {
  return listApiHistoryRows(projectId, caseId);
}

export async function getApiTestHistory(id: number) {
  return findApiHistoryRow(id);
}

export async function deleteApiTestHistory(id: number): Promise<void> {
  await deleteApiHistoryRow(id);
}

export async function getApiEnvironmentVariables(projectId: number, name: string) {
  const row = await findEnvironmentByName(projectId, name);
  return { name, base_url: String(row?.base_url || ''), variables: decryptVariables(row?.variables || '') };
}

export async function importPostmanCollections(projectId: number, files: any[], overwrite: boolean, actorName: string) {
  const result = await importPostmanFiles(projectId, files, overwrite);
  logAudit(actorName, 'postman_import', `project:${projectId}`, `环境 ${result.environments} 个、新增 ${result.cases} 个、更新 ${result.updated} 个、断言 ${result.assertions} 条`);
  return { ok: true, ...result };
}
