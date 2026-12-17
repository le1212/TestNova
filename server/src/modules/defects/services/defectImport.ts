import {
  DEFECT_FIELD_LABELS,
  DEFECT_TARGET_FIELDS,
  mapDefectResolution,
  mapDefectSeverity,
  mapDefectStatus,
  mapDefectType,
  parseReproSteps,
} from './defectImportParsing.js';
import { buildDefectTemplate, defectExportRows } from './defectImportExport.js';

export * from './defectImportParsing.js';
export { buildDefectTemplate, defectExportRows } from './defectImportExport.js';
/**
 * 缺陷导入：文件解析、字段映射、清洗校验、提交落库与批次撤销（禅道格式兼容）。
 *
 * 与用例导入（caseImport）同构的会话式三阶段管线：validate（试算）与 commit（落库）
 * 调用同一条管线，前端只提交「字段映射 + 行级修正」，保证预览所见 = 实际写入。
 * 文件解析与列名映射复用 caseImport 的共享工具（单一事实源），缺陷专属的差异：
 * - 目标字段是缺陷域字段（缺陷编号/标题/严重程度/所属模块/重现步骤…）；
 * - 禅道「重现步骤」的分段文本（"步骤/结果/备注" 键值段落）解析为 snapshot.steps 数组；
 * - 状态/严重程度/类型按缺陷域词表归一（禅道 1-4 档、激活/已解决/已关闭等）；
 * - 禅道「缺陷编号」落 defects.external_no 作外部溯源键，系统编号 defect_no 保持自治。
 */
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import * as caseImportRepo from '../../cases/index.js';
import * as defectsRepo from '../repositories/index.js';
import * as modulesRepo from '../../modtree/public.js';
import {
  normalizeDateText, normalizeModulePath, splitTags, mapPriorityDetail,
  type PipelineContext,
} from '../../cases/index.js';
import { normalizePatches, rawText, walkModulePath } from '../../../lib/importNormalize.js';
import { defectNoFromPrefix, projectCodePrefix } from '../domain/fields.js';

export type DefectRowAction = 'insert' | 'update' | 'skip' | 'invalid';

export interface DefectImportIssue {
  /** 数据行号（不含表头，从 1 开始） */
  row: number;
  field?: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface DefectImportRow {
  /** 会话内原始行下标（从 0 开始），行级修正按此定位 */
  index: number;
  values: Record<string, any>;
  raws: Record<string, any>;
  issues: DefectImportIssue[];
  existing_id: number | null;
  action: DefectRowAction;
}

export interface DefectPipelineStats {
  total: number;
  valid: number;
  error: number;
  warning: number;
  insert: number;
  update: number;
  skip: number;
  duplicate_in_file: number;
  duplicate_in_db: number;
}

export interface DefectPipelineResult {
  rows: DefectImportRow[];
  issues: DefectImportIssue[];
  stats: DefectPipelineStats;
  modules_to_create: string[];
}

export interface DefectPipelineContext extends PipelineContext {}

export interface DefectCommitOutcome {
  batch_id: number;
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
  total: number;
}

export interface DefectUndoOutcome {
  deleted: number;
  restored: number;
  retained: number;
  modules_removed: number;
}

/* -------------------------------------------------------------- 校验管线 */

type DefectDbContext = defectsRepo.DefectImportContextData;

/** 预载项目内的缺陷编号 / 用户 / 版本 / 模块，逐行校验不再打库（首参收 database，与 rounds 服务同一可测模式） */
export async function loadDefectDbContext(database: AsyncQueryable, projectId: number): Promise<DefectDbContext> {
  return defectsRepo.loadDefectImportContext(projectId, database);
}

/**
 * 匹配用户：显示名 / 用户名精确（大小写不敏感），未命中返回 null；
 * 未命中时再兼容禅道「姓名(#工号)」——剥掉全/半角括号后缀重试。
 */
function matchUser(userByName: Map<string, number>, name: any): number | null {
  const key = rawText(name).toLowerCase();
  if (!key) return null;
  return userByName.get(key) ?? userByName.get(key.replace(/（#[^）]*）|\(#[^)]*\)$/, '').trim()) ?? null;
}

/** 禅道导出的系统占位人名：已关闭缺陷的「指派给」常被写成 closed，视为无指派而非未知成员 */
const SYSTEM_ACTOR_NAMES = new Set(['closed', 'closed by', 'system', '自动']);

function isSystemActor(name: any): boolean {
  return SYSTEM_ACTOR_NAMES.has(rawText(name).toLowerCase());
}

/** 匹配版本：名称大小写不敏感；列组缺省返回 null（found=影响版本 / fixed=解决版本） */
function matchVersion(versionIds: DefectDbContext['versionIds'], name: any, column: 'found' | 'fixed'): number | null {
  const key = rawText(name).toLowerCase();
  return key ? versionIds.get(key)?.[column] ?? null : null;
}

/** 提交阶段：沿路径逐层查找或创建模块（与用例导入同一模块表；database 首参可测） */
async function resolveOrCreateDefectModule(database: AsyncQueryable, projectId: number, path: string, moduleByKey: Map<string, number>, createdOut: number[]): Promise<number | null> {
  if (!path) return null;
  let parentId: number | null = null;
  for (const level of path.split('/')) {
    const key = `${parentId ?? ''}|${level}`;
    const hit = moduleByKey.get(key);
    if (hit !== undefined) {
      parentId = hit;
      continue;
    }
    const max = await modulesRepo.findMaxModuleSort(projectId, parentId, database);
    parentId = await modulesRepo.insertModule({ projectId, name: level, code: '', sort: max + 1, parentId }, database);
    moduleByKey.set(key, parentId);
    createdOut.push(parentId);
  }
  return parentId;
}

/** 单行清洗：映射后的原始值规范成可落库值，无法识别的枚举降级为警告 */
function cleanDefectRow(values: Record<string, any>, issues: DefectImportIssue[], row: number, moduleHint?: string): void {
  const title = rawText(values.title);
  if (!title) {
    issues.push({ row, field: 'title', severity: 'error', code: 'MISSING_TITLE', message: '缺少必填字段「缺陷标题」' });
  } else {
    const collapsed = title.replace(/\s*\r?\n\s*/g, ' ').replace(/\s{2,}/g, ' ');
    if (collapsed !== title) {
      issues.push({ row, field: 'title', severity: 'warning', code: 'TITLE_NORMALIZED', message: '标题含换行或连续空格，已合并为单行' });
    }
    values.title = collapsed;
  }

  let modulePath = normalizeModulePath(values.module);
  if (!modulePath && moduleHint) modulePath = normalizeModulePath(moduleHint);
  values.module = modulePath;

  const severity = mapDefectSeverity(values.severity);
  if (severity.coerced && rawText(values.severity)) {
    issues.push({ row, field: 'severity', severity: 'warning', code: 'SEVERITY_COERCED', message: `严重程度「${rawText(values.severity)}」无法识别，已按「一般」处理` });
  }
  values.severity = severity.value;

  const priority = mapPriorityDetail(values.priority);
  if (priority.coerced && rawText(values.priority)) {
    issues.push({ row, field: 'priority', severity: 'warning', code: 'PRIORITY_COERCED', message: `优先级「${rawText(values.priority)}」无法识别，已按 P2 处理` });
  }
  values.priority = priority.value;

  const type = mapDefectType(values.type);
  if (type.coerced && rawText(values.type)) {
    issues.push({ row, field: 'type', severity: 'warning', code: 'TYPE_COERCED', message: `缺陷类型「${rawText(values.type)}」无法识别，已按「功能」处理` });
  }
  values.type = type.value;

  const status = mapDefectStatus(values.status);
  if (status.coerced && rawText(values.status)) {
    issues.push({ row, field: 'status', severity: 'warning', code: 'STATUS_COERCED', message: `缺陷状态「${rawText(values.status)}」无法识别，已按「新建」处理` });
  }
  values.status = status.value;

  const resolution = mapDefectResolution(values.resolution_type);
  if (resolution.coerced && rawText(values.resolution_type)) {
    issues.push({ row, field: 'resolution_type', severity: 'warning', code: 'RESOLUTION_COERCED', message: `解决方案「${rawText(values.resolution_type)}」无法识别，已留空` });
  }
  values.resolution_type = resolution.value;

  values.steps = parseReproSteps(values.steps);

  values.labels = splitTags(values.labels);

  if (values.target_fix_date !== undefined) {
    const date = normalizeDateText(values.target_fix_date);
    if (!date.ok) {
      issues.push({ row, field: 'target_fix_date', severity: 'warning', code: 'DATE_UNPARSED', message: `计划修复日期「${rawText(values.target_fix_date)}」无法识别为日期，将留空` });
      values.target_fix_date = '';
    } else {
      values.target_fix_date = date.text.slice(0, 10);
    }
  }

  for (const field of ['external_no', 'description', 'expected', 'actual', 'precondition', 'test_data', 'remark', 'environment', 'os', 'browser', 'device', 'build_version', 'assignee', 'reporter', 'found_version', 'fixed_version']) {
    if (values[field] !== undefined) values[field] = rawText(values[field]);
  }
}

/**
 * 跑一遍缺陷的映射 + 清洗 + 校验，不写库。
 * dbContext 传 null 时跳过库内匹配（离线试算 / 单测）；不传时内部自行预载。
 */
export function runDefectPipeline(
  rawRows: Record<string, any>[],
  ctx: DefectPipelineContext,
  dbContext: DefectDbContext | null = null
): DefectPipelineResult {
  const context = dbContext ?? { defectByExternal: new Map(), userByName: new Map(), versionIds: new Map(), moduleByKey: new Map() };
  const sourceTargets = Object.entries(ctx.mapping || {})
    .map(([source, target]) => ({ source, target: String(target || '') }))
    .filter((entry) => entry.target !== '__ignore__' && (DEFECT_TARGET_FIELDS as readonly string[]).includes(entry.target));
  const patches = normalizePatches(ctx.patches);
  const rows: DefectImportRow[] = [];
  const issues: DefectImportIssue[] = [];
  const modulesToCreate = new Set<string>();
  const seenInFile = new Set<string>();
  let duplicateInFile = 0;
  let duplicateInDb = 0;

  rawRows.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    if (Object.values(raw).every((value) => value === null || value === undefined || String(value).trim() === '')) return;
    const rowNumber = index + 1;
    const rowIssues: DefectImportIssue[] = [];
    const values: Record<string, any> = {};
    const firstSource = new Map<string, string>();
    for (const { source, target } of sourceTargets) {
      const value = raw[source];
      if (value === null || value === undefined || String(value).trim() === '') continue;
      if (values[target] !== undefined && String(values[target]).trim() !== '') {
        rowIssues.push({
          row: rowNumber,
          field: target,
          severity: 'warning',
          code: 'MULTI_SOURCE',
          message: `列「${firstSource.get(target)}」与「${source}」都映射到${DEFECT_FIELD_LABELS[target] ?? target}，已采用前者的值`,
        });
        continue;
      }
      if (!firstSource.has(target)) firstSource.set(target, source);
      values[target] = value;
    }
    const patch = patches.get(index);
    if (patch) {
      for (const [field, value] of Object.entries(patch)) {
        if ((DEFECT_TARGET_FIELDS as readonly string[]).includes(field) && String(value ?? '').trim() !== '') values[field] = String(value).trim();
      }
    }

    cleanDefectRow(values, rowIssues, rowNumber, ctx.moduleHint);

    const external = rawText(values.external_no);
    let existingId: number | null = null;
    let action: DefectRowAction = 'insert';
    if (context) {
      if (external) {
        // 文件内查重先于库内查重：同编号重复出现时仅第一条有效（与库内有无无关）
        if (seenInFile.has(external)) {
          rowIssues.push({ row: rowNumber, field: 'external_no', severity: 'error', code: 'DUPLICATE_IN_FILE', message: `文件内「缺陷编号 ${external}」出现多次，仅第一条导入` });
          action = 'invalid';
          duplicateInFile++;
        } else {
          seenInFile.add(external);
          existingId = context.defectByExternal.get(external) ?? null;
          if (existingId) {
            if (ctx.conflict === 'overwrite') {
              rowIssues.push({ row: rowNumber, field: 'external_no', severity: 'warning', code: 'OVERWRITE_EXISTING', message: `将覆盖库内已有缺陷（${external}）` });
              action = 'update';
            } else if (ctx.conflict === 'skip') {
              action = 'skip';
            } else {
              rowIssues.push({ row: rowNumber, field: 'external_no', severity: 'warning', code: 'DUPLICATE_IN_DB', message: `库内已存在「缺陷编号 ${external}」，仍将新增一条（系统会重新编号）` });
              duplicateInDb++;
            }
          }
        }
      }
      if (values.assignee !== undefined && rawText(values.assignee) && !isSystemActor(values.assignee) && !matchUser(context.userByName, values.assignee)) {
        rowIssues.push({ row: rowNumber, field: 'assignee', severity: 'warning', code: 'ASSIGNEE_UNMATCHED', message: `当前指派给「${values.assignee}」不在项目成员中，将留空` });
        values.assignee = '';
      }
      if (values.reporter !== undefined && rawText(values.reporter) && !isSystemActor(values.reporter) && !matchUser(context.userByName, values.reporter)) {
        rowIssues.push({ row: rowNumber, field: 'reporter', severity: 'warning', code: 'REPORTER_UNMATCHED', message: `由谁创建「${values.reporter}」不在项目成员中，将记为导入人` });
        values.reporter = '';
      }
      if (values.found_version !== undefined && rawText(values.found_version) && !matchVersion(context.versionIds, values.found_version, 'found')) {
        rowIssues.push({ row: rowNumber, field: 'found_version', severity: 'warning', code: 'VERSION_UNMATCHED', message: `影响版本「${values.found_version}」在项目中不存在，将留空` });
        values.found_version = '';
      }
      if (values.fixed_version !== undefined && rawText(values.fixed_version) && !matchVersion(context.versionIds, values.fixed_version, 'fixed')) {
        rowIssues.push({ row: rowNumber, field: 'fixed_version', severity: 'warning', code: 'VERSION_UNMATCHED', message: `解决版本「${values.fixed_version}」在项目中不存在，将留空` });
        values.fixed_version = '';
      }
      if (values.module && walkModulePath(context.moduleByKey, values.module) === null) modulesToCreate.add(values.module);
    }
    if (rowIssues.some((issue) => issue.severity === 'error')) action = 'invalid';

    rows.push({ index, values, raws: raw, issues: rowIssues, existing_id: existingId, action });
    issues.push(...rowIssues);
  });

  const countAction = (action: DefectRowAction) => rows.filter((row) => row.action === action).length;
  const stats: DefectPipelineStats = {
    total: rows.length,
    valid: rows.length - countAction('invalid'),
    error: countAction('invalid'),
    warning: rows.filter((row) => row.issues.some((issue) => issue.severity === 'warning')).length,
    insert: countAction('insert'),
    update: countAction('update'),
    skip: countAction('skip'),
    duplicate_in_file: duplicateInFile,
    duplicate_in_db: duplicateInDb,
  };
  return { rows, issues, stats, modules_to_create: [...modulesToCreate] };
}

/* -------------------------------------------------------------- 提交与撤销 */

export interface DefectCommitOptions extends DefectPipelineContext {
  filename: string;
  sessionId?: string;
  operator: { id?: number; name: string };
}

function defectSnapshot(values: Record<string, any>): Record<string, any> {
  return {
    precondition: values.precondition || '',
    test_data: values.test_data || '',
    steps: values.steps,
    expected: values.expected || '',
    actual: values.actual || '',
    remark: values.remark || '',
    environment: {
      os: values.os || '',
      browser: values.browser || '',
      device: values.device || '',
      build_version: values.build_version || '',
    },
  };
}

/** 提交流转输入：仅对非新建状态生成节点输入（各节点必填字段按工作流规范给默认文案） */
function transitionInputFor(status: string, values: Record<string, any>): Record<string, any> | null {
  switch (status) {
    case 'new':
    case 'pending_confirmation':
      return null;
    case 'acknowledged':
      return { transition_note: `导入历史缺陷：${rawText(values.remark) || '已确认，纳入处理'}` };
    case 'in_progress':
      return { transition_note: '导入历史缺陷：处理中' };
    case 'deferred':
      return { transition_note: `导入历史缺陷：${rawText(values.remark) || '延期处理'}` };
    case 'resolved':
      return { transition_note: `导入历史缺陷：${rawText(values.resolution_type) ? `解决方案 ${rawText(values.resolution_type)}` : '已解决'}` };
    case 'pending_verification':
      return { transition_note: '导入历史缺陷：已提交验证' };
    case 'closed':
      return { transition_note: '导入历史缺陷：已关闭' };
    case 'reopened':
      return { transition_note: '导入历史缺陷：重新打开' };
    default:
      return null;
  }
}

/**
 * 按缺陷管线结果落库：错误行不写入（计入 failed），其余按 add / overwrite / skip 执行。
 * - 新增行：先按「新建」创建拿到缺陷 id，非新建状态再补流转节点与 resolved_at（保证
 *   统计 / SLA / 动态时间线完整）；解决态同步 resolution。
 * - 覆盖行：更新字段并记录撤销快照（其后未被改动才允许回滚）。
 * 整个写入在一个事务内完成，并登记批次（kind='defect'）以支持整体撤销。
 * 首参收 database（与 rounds 服务同一可测模式），生产传 db、测试传内存夹具库。
 */
export async function commitDefects(database: AsyncDatabase, rawRows: Record<string, any>[], options: DefectCommitOptions, seedContext?: DefectDbContext): Promise<DefectCommitOutcome> {
  const context = seedContext ?? await loadDefectDbContext(database, options.projectId);
  const result = runDefectPipeline(rawRows, options, context);
  const insertedIds: number[] = [];
  const updatedSnapshots: Array<{ id: number; before: Record<string, any> }> = [];
  const createdModules: number[] = [];
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  let failed = 0;

  const projectCode = await defectsRepo.findDefectProjectCode(options.projectId, database);

  const batchId = await database.tx(async (tx) => {
    const batchId = await defectsRepo.insertDefectImportBatch({
      projectId: options.projectId,
      sessionId: options.sessionId ?? null,
      filename: options.filename,
      total: result.stats.total,
      mapping: JSON.stringify(options.mapping || {}),
      createdBy: options.operator.id ?? null,
      createdByName: options.operator.name,
    }, tx);

    for (const row of result.rows) {
      if (row.action === 'invalid') { failed++; continue; }
      if (row.action === 'skip') { skipped++; continue; }
      const values = row.values;
      const moduleId = values.module ? await resolveOrCreateDefectModule(tx, options.projectId, values.module, context.moduleByKey, createdModules) : null;
      const snapshotJson = JSON.stringify({ ...defectSnapshot(values), module_id: moduleId });
      const reporterId = values.reporter ? matchUser(context.userByName, values.reporter) : (options.operator.id ?? null);
      const assigneeId = values.assignee ? matchUser(context.userByName, values.assignee) : null;
      const status = values.status || 'new';
      const foundVersionId = values.found_version ? matchVersion(context.versionIds, values.found_version, 'found') : null;
      const fixedVersionId = values.fixed_version ? matchVersion(context.versionIds, values.fixed_version, 'fixed') : null;

      if (row.action === 'update' && row.existing_id) {
        const before = await defectsRepo.findDefectImportSnapshot(row.existing_id, tx);
        await defectsRepo.updateImportedDefect({
          id: row.existing_id,
          externalNo: rawText(values.external_no) || null,
          title: values.title,
          description: values.description || '',
          severity: values.severity,
          priority: values.priority,
          defectType: values.type,
          environment: values.environment || null,
          assigneeUserId: assigneeId,
          snapshot: snapshotJson,
          foundInVersionId: foundVersionId,
          fixedInVersionId: fixedVersionId,
          targetFixDate: values.target_fix_date || null,
          labels: JSON.stringify(values.labels),
          importBatchId: batchId,
        }, tx);
        updatedSnapshots.push({ id: row.existing_id, before: before ?? {} });
        updated++;
        continue;
      }

      const defectId = await defectsRepo.insertImportedDefect({
        projectId: options.projectId,
        defectNo: `TEMP-${Date.now()}-${batchId}-${row.index}`,
        externalNo: rawText(values.external_no) || null,
        title: values.title,
        description: values.description || '',
        severity: values.severity,
        priority: values.priority,
        defectType: values.type,
        environment: values.environment || null,
        reporterUserId: reporterId,
        assigneeUserId: assigneeId,
        snapshot: snapshotJson,
        foundInVersionId: foundVersionId,
        targetFixDate: values.target_fix_date || null,
        labels: JSON.stringify(values.labels),
        importBatchId: batchId,
      }, tx);
      await defectsRepo.updateImportedDefectNumber(defectId, defectNoFromPrefix(projectCodePrefix(projectCode, options.projectId), defectId), tx);

      if (status !== 'new') {
        const transitionInput = transitionInputFor(status, values);
        await defectsRepo.insertImportedDefectNode({
          defectId,
          toStatus: status,
          assignedByUserId: options.operator.id ?? null,
          assignedToUserId: assigneeId ?? reporterId,
          inputJson: JSON.stringify(transitionInput || {}),
        }, tx);
        // resolution_type 是解决方案规范列（工作流与统计读取），resolution 是兼容旧链路的文本列；解决态两处同写
        await defectsRepo.applyImportedDefectStatus({
          defectId,
          status,
          resolutionType: status === 'resolved' ? (values.resolution_type || 'fixed') : null,
        }, tx);
      }

      insertedIds.push(defectId);
      inserted++;
    }

    await caseImportRepo.updateImportBatchResult({
      batchId,
      inserted,
      updated,
      skipped,
      failed,
      undoData: JSON.stringify({ inserted_ids: insertedIds, updated: updatedSnapshots, created_module_ids: createdModules }),
    }, tx);
    return batchId;
  });

  return { batch_id: batchId, inserted, updated, skipped, failed, total: result.stats.total };
}

/**
 * 撤销整个缺陷导入批次：删除本批新增（已有评论/事件/附件关联的保留，只摘掉批次标记）、
 * 恢复被覆盖且其后未被改动过的缺陷、清理本批创建且已空置的模块。
 * 首参收 database（与 rounds 服务同一可测模式），生产传 db、测试传内存夹具库。
 */
export async function undoDefectImportBatch(database: AsyncDatabase, batchId: number): Promise<DefectUndoOutcome> {
  const batch = await defectsRepo.findDefectImportBatch(batchId, database);
  if (!batch) throw new Error('导入批次不存在');
  if (batch.kind !== 'defect') throw new Error('该批次不是缺陷导入批次');
  const undo = (() => {
    try {
      const value = JSON.parse(batch.undo_data || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch {
      return {};
    }
  })() as {
    inserted_ids?: number[];
    updated?: Array<{ id: number; before: Record<string, any> }>;
    created_module_ids?: number[];
  };
  let deleted = 0;
  let restored = 0;
  let retained = 0;
  let modulesRemoved = 0;

  await database.tx(async (tx) => {
    for (const rawId of undo.inserted_ids || []) {
      const id = Number(rawId);
      if (!(await defectsRepo.findDefectInImportBatch(id, batchId, tx))) continue;
      if (await defectsRepo.defectHasComments(id, tx) || await defectsRepo.defectHasNonImportEvents(id, tx) || await defectsRepo.defectHasAttachments(id, tx)) {
        await defectsRepo.clearDefectImportBatchFlag(id, tx);
        retained++;
        continue;
      }
      await defectsRepo.deleteDefect(id, tx);
      deleted++;
    }

    for (const item of undo.updated || []) {
      const id = Number(item.id);
      const current = await defectsRepo.findDefectImportCurrentStamp(id, batchId, tx);
      if (!current) continue;
      const before = item.before || {};
      // 覆盖后又被改过的缺陷不回滚，避免撤销把后续编辑一并抹掉
      if (current.updated_at !== before.updated_at) {
        await defectsRepo.clearDefectImportBatchFlag(id, tx);
        retained++;
        continue;
      }
      await defectsRepo.restoreImportedDefect({
        id,
        externalNo: before.external_no ?? null,
        title: before.title,
        description: before.description,
        severity: before.severity,
        priority: before.priority,
        defectType: before.defect_type,
        environment: before.environment,
        assigneeUserId: before.assignee_user_id,
        snapshot: before.snapshot,
        foundInVersionId: before.found_in_version_id,
        fixedInVersionId: before.fixed_in_version_id,
        targetFixDate: before.target_fix_date,
        labels: before.labels,
        updatedAt: before.updated_at,
      }, tx);
      restored++;
    }

    for (const rawModuleId of undo.created_module_ids || []) {
      const moduleId = Number(rawModuleId);
      if (await modulesRepo.moduleHasChildren(moduleId, tx) || await defectsRepo.moduleUsedByDefect(moduleId, tx) || await modulesRepo.moduleInUse(moduleId, tx)) continue;
      await modulesRepo.deleteModule(moduleId, tx);
      modulesRemoved++;
    }
  });

  return { deleted, restored, retained, modules_removed: modulesRemoved };
}

