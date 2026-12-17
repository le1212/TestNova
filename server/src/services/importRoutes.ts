/** 导入会话语义：创建/试算/提交/撤销、测试状态导入与缺陷导入管线。 */
import { randomUUID } from 'node:crypto';
import { asyncDb } from '../db.js';
import { ApiError } from '../errors.js';
import { logAudit } from '../modules/platform/public.js';
import { hasPermissionAsync, isSystemAdminAsync } from '../rbac.js';
import { scheduleProjectIndex } from '../ai/rag.js';
import { parseXmindBuffer } from './xmindImport.js';
import {
  buildMapping,
  commitParsedCases,
  findProjectById,
  parseFile,
  runPipeline,
  undoImportBatch,
  type ConflictStrategy,
  type ParsedFile,
  type PipelineContext,
} from '../modules/cases/index.js';
import {
  buildDefectMapping,
  commitDefects,
  loadDefectDbContext,
  parseDefectFile,
  runDefectPipeline,
  undoDefectImportBatch,
  type DefectCommitOutcome,
} from '../modules/defects/index.js';
import {
  countVersionRounds,
  deleteExpiredImportSessions,
  findImportBatchById,
  findImportSessionById,
  
  findModuleNameById,
  findVersionForImport,
  insertClosedRound,
  insertImportedExecRecord,
  insertImportSession,
  listCasesWithImportedStatus,
  listDefectImportBatches,
  type ImportBatchRow,
  type ImportSessionRow,
} from '../repositories/importRoutes.js';

/** 单次导入行数上限，防止一次拖垮服务 */
export const MAX_IMPORT_ROWS = 20000;
/** 试算结果返回前端的行数上限（问题清单总是全量返回） */
export const MAX_PREVIEW_ROWS = 1000;

export interface ImportActionResult {
  status: number;
  body: Record<string, any>;
}

interface SessionUser {
  id?: number;
  role?: string;
  display_name?: string;
  username?: string;
}

/** 修复 multer 中文文件名乱码：浏览器按 UTF-8 发送，busboy 按 latin1 解码 */
function fixFilename(name: string): string {
  const repaired = Buffer.from(name, 'latin1').toString('utf-8');
  return repaired.includes('\uFFFD') ? name : repaired;
}

function safeParse(json: any, fallback: any): any {
  try {
    return JSON.parse(json) ?? fallback;
  } catch {
    return fallback;
  }
}

/** 会话内前若干行的字段样例值，供映射面板显示「这列大概是什么」 */
function fieldSamples(rawRows: Record<string, any>[], fields: string[]): Record<string, string> {
  const samples: Record<string, string> = {};
  for (const field of fields) {
    for (const row of rawRows) {
      const value = row?.[field];
      if (value === null || value === undefined || String(value).trim() === '') continue;
      samples[field] = String(value).trim().slice(0, 60);
      break;
    }
  }
  return samples;
}

/** 读取会话并做归属校验：仅上传者本人或管理员可继续操作 */
export async function loadImportSession(
  sessionId: string,
  user: SessionUser | undefined,
): Promise<{ session: ImportSessionRow } | ImportActionResult> {
  const session = await findImportSessionById(sessionId);
  if (!session) {
    return { status: 404, body: { error: '导入会话不存在或已过期，请重新上传文件' } };
  }
  const isOwner = session.created_by !== null && Number(session.created_by) === Number(user?.id);
  if (!isOwner && !(user?.id != null && await isSystemAdminAsync(user.id))) {
    return { status: 403, body: { error: '只能操作自己上传的导入会话' } };
  }
  return { session };
}

/** 从请求体组装管线上下文；映射与行级修正始终以服务端会话数据为准，前端只提供增量 */
export function buildImportPipelineContext(session: ImportSessionRow, body: any): PipelineContext {
  const rawMapping = body?.mapping;
  const rawPatches = body?.patches;
  return {
    projectId: Number(session.project_id),
    conflict: (['add', 'overwrite', 'skip'] as ConflictStrategy[]).includes(body?.conflict) ? body.conflict : 'add',
    mapping: rawMapping && typeof rawMapping === 'object' ? rawMapping : safeParse(session.suggested_mapping, {}),
    patches: rawPatches && typeof rawPatches === 'object' ? rawPatches : {},
    moduleHint: String(body?.module_hint || ''),
  };
}

function isImportError(value: { session: ImportSessionRow } | ImportActionResult): value is ImportActionResult {
  return 'status' in value;
}

export async function createImportSession(input: {
  projectId: number;
  kind: 'case' | 'defect';
  filename: string;
  buffer: Buffer;
  userId: number | null;
}): Promise<ImportActionResult> {
  if (!(await findProjectById(input.projectId))) {
    return { status: 404, body: { error: '项目不存在' } };
  }
  const filename = fixFilename(input.filename);
  // xmind 是 zip 包需异步解流（yauzl），其余格式同步分派
  const isXmind = input.kind === 'case' && filename.toLowerCase().endsWith('.xmind');
  const parsed: ParsedFile = isXmind
    ? await parseXmindBuffer(input.buffer)
    : input.kind === 'defect' ? parseDefectFile(filename, input.buffer) : parseFile(filename, input.buffer);
  if (parsed.rawRows.length > MAX_IMPORT_ROWS) {
    return { status: 400, body: { error: `单次最多导入 ${MAX_IMPORT_ROWS} 行，当前文件约 ${parsed.rawRows.length} 行，请拆分后重试` } };
  }
  // 解析失败（无数据行）时仍建会话，让前端展示具体原因并允许换文件
  await deleteExpiredImportSessions();
  const sessionId = randomUUID();
  const suggested = input.kind === 'defect' ? buildDefectMapping(parsed.fields) : buildMapping(parsed.fields);
  const mapping: Record<string, string> = {};
  for (const entry of suggested) mapping[entry.source] = entry.target || '__ignore__';
  await insertImportSession({
    id: sessionId,
    projectId: input.projectId,
    createdBy: input.userId,
    filename,
    format: parsed.format,
    totalRows: parsed.rawRows.length,
    rawRows: JSON.stringify(parsed.rawRows),
    suggestedMapping: JSON.stringify(mapping),
    sheetInfo: JSON.stringify(parsed.sheetInfo),
    kind: input.kind,
  });
  return {
    status: 200,
    body: {
      session_id: sessionId,
      filename,
      format: parsed.format,
      total: parsed.rawRows.length,
      fields: parsed.fields,
      mapping,
      samples: fieldSamples(parsed.rawRows, parsed.fields),
      sheet_info: parsed.sheetInfo,
      errors: parsed.errors,
    },
  };
}

/** 试算：跑完整管线但不写库，返回逐行结果、问题清单与新增 / 覆盖 / 跳过预估 */
export async function validateImportSessionRow(
  session: ImportSessionRow,
  body: any,
): Promise<ImportActionResult> {
  const rawRows = safeParse(session.raw_rows, []);
  if (!rawRows.length) {
    return { status: 400, body: { error: '该会话没有可导入的数据行，请重新上传文件' } };
  }
  const result = await runPipeline(rawRows, buildImportPipelineContext(session, body));
  return {
    status: 200,
    body: {
      ...result,
      rows: result.rows.slice(0, MAX_PREVIEW_ROWS).map(({ raws, ...rest }) => rest),
      rows_truncated: result.rows.length > MAX_PREVIEW_ROWS,
    },
  };
}

/** 提交：服务端用同一管线重新校验后落库，错误行不写入并计入 failed */
export async function commitImportSessionRow(
  session: ImportSessionRow,
  body: any,
  user: SessionUser | undefined,
): Promise<ImportActionResult> {
  const rawRows = safeParse(session.raw_rows, []);
  if (!rawRows.length) {
    return { status: 400, body: { error: '该会话没有可导入的数据行，请重新上传文件' } };
  }
  const outcome = await commitParsedCases(rawRows, {
    ...buildImportPipelineContext(session, body),
    filename: session.filename,
    sessionId: session.id,
    operator: { id: user?.id, name: user?.display_name || user?.username || '' },
  });
  scheduleProjectIndex(Number(session.project_id));
  logAudit(
    user?.display_name || user?.username,
    'case_import',
    `project:${session.project_id}`,
    `导入用例「${session.filename}」（新增 ${outcome.inserted}、覆盖 ${outcome.updated}、跳过 ${outcome.skipped}、失败 ${outcome.failed}，批次 #${outcome.batch_id}）`,
  );
  return { status: 200, body: { ...outcome, undo_available: outcome.inserted + outcome.updated > 0 } };
}

/** 撤销导入批次：删除本批新增、恢复被覆盖用例、清理本批创建的空模块 */
export async function undoImportBatchById(
  batchId: number,
  user: SessionUser | undefined,
): Promise<ImportActionResult> {
  const batch: ImportBatchRow | undefined = await findImportBatchById(batchId);
  if (!batch) {
    return { status: 404, body: { error: '导入批次不存在' } };
  }
  const isOwner = batch.created_by !== null && Number(batch.created_by) === Number(user?.id);
  if (!isOwner && !(user?.id != null && await isSystemAdminAsync(user.id))) {
    return { status: 403, body: { error: '只能撤销自己发起的导入' } };
  }
  // 撤销是删除类写操作：除所有权外仍需对应项目权限（成员被移除/降权后不得继续撤销）。
  const permission = batch.kind === 'defect' ? 'bug.create' : 'case.import';
  if (!user?.id || !(await hasPermissionAsync(user.id, permission, Number(batch.project_id)))) {
    return { status: 403, body: { error: 'permission_denied', permission } };
  }
  try {
    const outcome = batch.kind === 'defect' ? await undoDefectImportBatch(asyncDb, batchId) : await undoImportBatch(batchId);
    if (batch.kind !== 'defect') scheduleProjectIndex(Number(batch.project_id));
    logAudit(
      user?.display_name || user?.username,
      batch.kind === 'defect' ? 'defect_import_undo' : 'case_import_undo',
      `batch:${batchId}`,
      `撤销导入「${batch.filename}」（删除 ${outcome.deleted}、恢复 ${outcome.restored}、保留 ${outcome.retained}）`,
    );
    return { status: 200, body: outcome };
  } catch (error: any) {
    return { status: 400, body: { error: error?.message || '撤销失败' } };
  }
}

/* ---------------- 测试状态导入 ---------------- */

function mapStatusToResult(status?: string): string | null {
  const value = String(status || '').trim().toUpperCase();
  if (['PASS', '通过', 'P'].includes(value)) return 'passed';
  if (['FAIL', 'FAILED', '失败', 'F'].includes(value)) return 'failed';
  if (['SKIP', 'SKIPPED', '跳过', 'S', 'BLOCKED', '阻塞', 'B'].includes(value)) return value === 'BLOCKED' || value === '阻塞' ? 'blocked' : 'skipped';
  return null;
}

export async function previewImportStatus(projectId: number, versionId?: number | null): Promise<Record<string, unknown>> {
  // version_id 仅用于前端回显，但必须先校验归属，避免借预览接口探测他项目版本是否存在。
  if (versionId && !(await findVersionForImport(versionId, projectId))) {
    throw new ApiError(404, '版本不存在或不属于该项目', { error: 'version_not_found', message: '版本不存在或不属于该项目' });
  }
  const rows = await listCasesWithImportedStatus(projectId);
  const stats: Record<string, number> = { passed: 0, failed: 0, blocked: 0, skipped: 0, unrecognized: 0 };
  for (const row of rows) {
    const result = mapStatusToResult(safeParse(row.custom, {}).test_status);
    if (result) stats[result]++;
    else stats.unrecognized++;
  }
  return { total: rows.length, stats };
}

export async function importTestStatus(input: {
  projectId: number;
  versionId: number;
  roundName?: string;
  user: SessionUser | undefined;
}): Promise<ImportActionResult> {
  if (!input.projectId || !input.versionId) {
    return { status: 400, body: { error: '缺少项目或版本' } };
  }
  const version = await findVersionForImport(input.versionId, input.projectId);
  if (!version) {
    return { status: 404, body: { error: '版本不存在' } };
  }
  const roundCount = await countVersionRounds(input.versionId);
  const roundId = await insertClosedRound({
    versionId: input.versionId,
    name: input.roundName?.trim() || `导入测试状态（第 ${roundCount + 1} 轮）`,
    createdBy: input.user?.display_name || input.user?.username || '',
  });

  const rows = await listCasesWithImportedStatus(input.projectId);
  const results = { inserted: 0, unrecognized: 0 };
  await asyncDb.tx(async (tx) => {
    for (const row of rows) {
      const custom = safeParse(row.custom, {});
      const result = mapStatusToResult(custom.test_status);
      if (!result) {
        results.unrecognized++;
        continue;
      }
      const moduleName = row.module_id ? (await findModuleNameById(Number(row.module_id), tx)) || '' : '';
      const snapshot = {
        title: row.title,
        module: moduleName,
        priority: row.priority,
        precondition: row.precondition,
        steps: JSON.parse(String(row.steps || '[]')),
        expected: row.expected,
      };
      const executedAt = custom.tested_at && /^\d{4}-\d{2}-\d{2}/.test(String(custom.tested_at))
        ? String(custom.tested_at).slice(0, 19).replace('T', ' ')
        : new Date().toLocaleString('sv-SE').replace('T', ' ');
      const note = result === 'failed' && custom.actual_result
        ? `导入的实际结果：${String(custom.actual_result).slice(0, 500)}`
        : (custom.remark ? String(custom.remark).slice(0, 500) : '');
      await insertImportedExecRecord({
        caseId: Number(row.id),
        versionId: input.versionId,
        roundId,
        result,
        note,
        snapshot: JSON.stringify(snapshot),
        executedAt,
      }, tx);
      results.inserted++;
    }
  });
  logAudit(input.user?.display_name || input.user?.username, 'import_status', `version:${input.versionId}`, `导入测试状态生成执行记录（${results.inserted} 条，未识别 ${results.unrecognized}）`);
  return { status: 200, body: { round_id: roundId, ...results, total: rows.length } };
}

/* ---------------- 缺陷导入 ---------------- */

/** 读取缺陷会话：复用 loadImportSession 的归属校验，额外要求 kind='defect' 防跨域误用 */
export async function loadDefectSession(
  sessionId: string,
  user: SessionUser | undefined,
): Promise<{ session: ImportSessionRow } | ImportActionResult> {
  const result = await loadImportSession(sessionId, user);
  if (isImportError(result)) return result;
  if (result.session.kind !== 'defect') {
    return { status: 400, body: { error: '该会话不是缺陷导入会话' } };
  }
  return result;
}

export async function validateDefectSessionRow(session: ImportSessionRow, body: any): Promise<ImportActionResult> {
  const rawRows = safeParse(session.raw_rows, []);
  if (!rawRows.length) return { status: 400, body: { error: '该会话没有可导入的数据行，请重新上传文件' } };
  const context = await loadDefectDbContext(asyncDb, session.project_id);
  const result = runDefectPipeline(rawRows, buildImportPipelineContext(session, body), context);
  return {
    status: 200,
    body: {
      ...result,
      rows: result.rows.slice(0, MAX_PREVIEW_ROWS).map(({ raws, ...rest }) => rest),
      rows_truncated: result.rows.length > MAX_PREVIEW_ROWS,
    },
  };
}

export async function commitDefectSessionRow(
  session: ImportSessionRow,
  body: any,
  user: SessionUser | undefined,
): Promise<ImportActionResult> {
  const rawRows = safeParse(session.raw_rows, []);
  if (!rawRows.length) return { status: 400, body: { error: '该会话没有可导入的数据行，请重新上传文件' } };
  const context = await loadDefectDbContext(asyncDb, session.project_id);
  const outcome: DefectCommitOutcome = await commitDefects(asyncDb, rawRows, {
    ...buildImportPipelineContext(session, body),
    filename: session.filename,
    sessionId: session.id,
    operator: { id: user?.id, name: user?.display_name || user?.username || '' },
  }, context);
  logAudit(
    user?.display_name || user?.username,
    'defect_import',
    `project:${session.project_id}`,
    `导入缺陷「${session.filename}」（新增 ${outcome.inserted}、覆盖 ${outcome.updated}、跳过 ${outcome.skipped}、失败 ${outcome.failed}，批次 #${outcome.batch_id}）`,
  );
  return { status: 200, body: { ...outcome, undo_available: outcome.inserted + outcome.updated > 0 } };
}

export function listDefectBatches(projectId: number) {
  return listDefectImportBatches(projectId, 20);
}
