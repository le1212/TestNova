import {
  FIELD_LABELS,
  mapPriorityDetail,
  mapSmoke,
  mapStatusDetail,
  mapTypeDetail,
  normalizeDateText,
  normalizeModulePath,
  splitEndpoints,
  splitTags,
  TARGET_FIELDS,
  type CommitOutcome,
  type ImportIssue,
  type ImportRow,
  type PipelineContext,
  type PipelineResult,
  type PipelineStats,
  type RowAction,
  type UndoOutcome,
} from './caseImportParsing.js';
import {
  findOrCreateModule,
  loadDbContext,
  matchEndpoints,
  matchRequirementRefs,
  resolveModuleId,
  resolveOrCreateModule,
  type DbContext,
} from './caseImportModules.js';

export * from './caseImportParsing.js';
export { findOrCreateModule, loadDbContext, matchEndpoints, matchRequirementRefs, resolveModuleId } from './caseImportModules.js';
/**
 * 用例导入：文件解析、字段映射引擎与服务端清洗 / 校验 / 提交管线。
 *
 * 单一事实源：validate（试算）与 commit（落库）调用同一条管线，前端只提交「字段映射 + 行级修正」，
 * 不再自己拼装行数据，避免预览与实际写入不一致。
 */
import * as XLSX from 'xlsx';
import { backfillCaseModulesFromPointsInTx, bootstrapRequirementModulesInTx } from '../../requirements/public.js';
import { asyncDb } from '../../../db.js';
import { assignGeneratedCaseIdentifier } from './caseIdentifier.js';
import { caseEndpointIds, replaceCaseEndpoints } from './caseEndpoints.js';
import { splitSteps } from './caseSteps.js';
import {
  normalizePatches,
  rawText,
  walkModulePath,
} from '../../../lib/importNormalize.js';
import {
  caseExistsInImportBatch,
  caseHasDefectLinks,
  caseHasExecRecords,
  clearCaseImportBatch,
  deleteCase,
  findCaseSnapshotForImport,
  findCaseUpdatedAtInImportBatch,
  findImportBatch,
  insertCaseFromImport,
  insertImportBatch,
  restoreCaseFromImport,
  updateCaseFromImport,
  updateImportBatchResult,
} from '../repositories/caseImport.js';
import {
  deleteModule,
  moduleHasChildren,
  moduleInUse,
} from '../../modtree/public.js';

export { splitSteps };

/** 单行的字段清洗：把映射后的原始值规范成可落库的值，并把兜底动作降级为警告 */
function cleanRow(values: Record<string, any>, issues: ImportIssue[], row: number, moduleHint?: string): void {
  const title = String(values.title ?? '').trim();
  if (!title) {
    issues.push({ row, field: 'title', severity: 'error', code: 'MISSING_TITLE', message: '缺少必填字段「标题」' });
  } else {
    const collapsed = title.replace(/\s*\r?\n\s*/g, ' ').replace(/\s{2,}/g, ' ');
    if (collapsed !== title) {
      issues.push({ row, field: 'title', severity: 'warning', code: 'TITLE_NORMALIZED', message: '标题含换行或连续空格，已合并为单行' });
    }
    values.title = collapsed;
  }

  let modulePath = normalizeModulePath(values.module);
  if (!modulePath) {
    const levels = [values.module1, values.module2, values.module3].map((level) => normalizeModulePath(level)).filter(Boolean);
    if (levels.length) modulePath = levels.join('/');
  }
  if (!modulePath && moduleHint) modulePath = normalizeModulePath(moduleHint);
  values.module = modulePath;
  delete values.module1;
  delete values.module2;
  delete values.module3;

  const priority = mapPriorityDetail(values.priority);
  if (priority.coerced && rawText(values.priority)) {
    issues.push({ row, field: 'priority', severity: 'warning', code: 'PRIORITY_COERCED', message: `优先级「${rawText(values.priority)}」无法识别，已按 ${priority.value} 处理` });
  }
  values.priority = priority.value;

  const type = mapTypeDetail(values.type);
  if (type.coerced && rawText(values.type)) {
    issues.push({ row, field: 'type', severity: 'warning', code: 'TYPE_COERCED', message: `类型「${rawText(values.type)}」不在 功能/接口/性能/兼容/安全 之内，已按「${type.value}」处理` });
  }
  values.type = type.value;

  const status = mapStatusDetail(values.status);
  if (status.coerced && rawText(values.status)) {
    issues.push({ row, field: 'status', severity: 'warning', code: 'STATUS_COERCED', message: `状态「${rawText(values.status)}」无法识别，已按「生效」处理` });
  }
  values.status = status.value;

  values.tags = splitTags(values.tags);
  values.steps = splitSteps(values.steps);
  values.endpoints = splitEndpoints(values.endpoints);

  if (values.tested_at !== undefined) {
    const date = normalizeDateText(values.tested_at);
    if (!date.ok) {
      issues.push({ row, field: 'tested_at', severity: 'warning', code: 'DATE_UNPARSED', message: `测试时间「${rawText(values.tested_at)}」无法识别为日期，将按原文保留` });
    }
    values.tested_at = date.text;
  }
  if (values.smoke_test !== undefined && rawText(values.smoke_test)) values.smoke_test = mapSmoke(values.smoke_test);

  for (const field of ['external_id', 'precondition', 'expected', 'author', 'test_data', 'actual_result', 'test_status', 'tester', 'remark', 'case_level', 'scenario', 'design_tech']) {
    if (values[field] !== undefined) values[field] = String(values[field]).trim();
  }
}

/**
 * 跑一遍完整的映射 + 清洗 + 校验，不写库。
 * dbContext 传 null 时跳过库内匹配（离线试算 / 单测）；不传时内部自行预载。
 */
export async function runPipeline(
  rawRows: Record<string, any>[],
  ctx: PipelineContext,
  dbContext?: DbContext | null
): Promise<PipelineResult> {
  const context = dbContext === undefined ? await loadDbContext(ctx.projectId) : dbContext;
  const sourceTargets = Object.entries(ctx.mapping || {})
    .map(([source, target]) => ({ source, target: String(target || '') }))
    .filter((entry) => entry.target !== '__ignore__' && TARGET_FIELDS.includes(entry.target));
  const patches = normalizePatches(ctx.patches);
  const rows: ImportRow[] = [];
  const issues: ImportIssue[] = [];
  const modulesToCreate = new Set<string>();
  const unmatchedEndpoints = new Set<string>();
  const seenInFile = new Set<string>();
  let duplicateInFile = 0;
  let duplicateInDb = 0;
  let similarInDb = 0;
  let requirementMatched = 0;
  let requirementUnmatched = 0;

  rawRows.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    if (Object.values(raw).every((value) => value === null || value === undefined || String(value).trim() === '')) return;
    const rowNumber = index + 1;
    const rowIssues: ImportIssue[] = [];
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
          message: `列「${firstSource.get(target)}」与「${source}」都映射到${FIELD_LABELS[target] ?? target}，已采用前者的值`,
        });
        continue;
      }
      if (!firstSource.has(target)) firstSource.set(target, source);
      values[target] = value;
    }
    const patch = patches.get(index);
    if (patch) {
      for (const [field, value] of Object.entries(patch)) {
        if (TARGET_FIELDS.includes(field) && String(value ?? '').trim() !== '') values[field] = String(value).trim();
      }
    }
    cleanRow(values, rowIssues, rowNumber, ctx.moduleHint);

    const duplicateKey = `${values.title ?? ''}\u0000${values.module ?? ''}`;
    if (values.title && seenInFile.has(duplicateKey)) {
      rowIssues.push({ row: rowNumber, field: 'title', severity: 'warning', code: 'DUPLICATE_IN_FILE', message: '文件内存在同名同模块用例，请确认是否重复' });
      duplicateInFile++;
    }
    if (values.title) seenInFile.add(duplicateKey);

    let existingId: number | null = null;
    let action: RowAction = 'insert';
    if (context) {
      const external = String(values.external_id ?? '').trim();
      const moduleId = values.module ? walkModulePath(context.moduleByKey, values.module) : null;
      const byExternal = external ? context.caseByExternal.get(external) : undefined;
      const byTitle = values.title ? context.caseByTitleModule.get(`${values.title}\u0000${moduleId ?? ''}`) : undefined;
      existingId = byExternal ?? byTitle ?? null;
      if (existingId) {
        if (ctx.conflict === 'overwrite') {
          rowIssues.push({ row: rowNumber, field: 'title', severity: 'warning', code: 'OVERWRITE_EXISTING', message: `将覆盖库内已有用例（${external || `ID ${existingId}`}）` });
          action = 'update';
        } else if (ctx.conflict === 'skip') {
          action = 'skip';
        } else {
          rowIssues.push({ row: rowNumber, field: 'title', severity: 'warning', code: 'DUPLICATE_IN_DB', message: `库内已存在同名用例（${external || `ID ${existingId}`}），仍将新增一条` });
          duplicateInDb++;
        }
      }
      // 内容相似度标记：标题不同但测试方向与内容大致一样的重复用例，标题查重覆盖不到；
      // 已有同名命中（existingId）的行不再叠加，避免一行两条重复警告。只提示不改变新增动作
      if (action === 'insert' && !existingId && context.similarIndex && values.title) {
        const similar = context.similarIndex.findSimilar({ title: values.title, precondition: values.precondition, steps: values.steps, expected: values.expected });
        if (similar) {
          rowIssues.push({
            row: rowNumber,
            field: 'title',
            severity: 'warning',
            code: 'SIMILAR_IN_DB',
            message: `库内存在内容相似的用例「${similar.title}」（相似度 ${Math.round(similar.similarity * 100)}%，模块：${similar.module || '未分类'}），请确认是否重复`,
          });
          similarInDb++;
        }
      }
      if (values.module && moduleId === null) modulesToCreate.add(values.module);
      if (values.endpoints.length) {
        const { unmatched } = matchEndpoints(context.endpointIds, values.endpoints);
        for (const name of unmatched) {
          rowIssues.push({ row: rowNumber, field: 'endpoints', severity: 'warning', code: 'ENDPOINT_UNMATCHED', message: `涉及端「${name}」在项目中不存在，将被忽略` });
          unmatchedEndpoints.add(name);
        }
      }
      // 需求点受控匹配（编号优先、支持多值拆分）：唯一命中才落链；未命中/歧义给警告且保持原有归属不变
      if (values.requirement_point !== undefined && String(values.requirement_point).trim() !== '') {
        const matched = matchRequirementRefs(String(values.requirement_point), context.requirementPoints);
        if (matched.ids.length === 1) {
          values.requirement_point_id = matched.ids[0];
          requirementMatched++;
        } else if (matched.ids.length > 1) {
          rowIssues.push({
            row: rowNumber,
            field: 'requirement_point',
            severity: 'warning',
            code: 'REQUIREMENT_AMBIGUOUS',
            message: `需求点「${values.requirement_point}」命中 ${matched.ids.length} 个不同需求点，用例只能归属一个，已保留原关联`,
          });
          requirementUnmatched++;
        } else {
          rowIssues.push({
            row: rowNumber,
            field: 'requirement_point',
            severity: 'warning',
            code: 'REQUIREMENT_UNMATCHED',
            message: `需求点「${matched.unresolved.join('、')}」在项目中不存在，已保留原关联`,
          });
          requirementUnmatched++;
        }
      }
    }
    if (rowIssues.some((issue) => issue.severity === 'error')) action = 'invalid';

    rows.push({ index, values, raws: raw, issues: rowIssues, existing_id: existingId, action });
    issues.push(...rowIssues);
  });

  const countAction = (action: RowAction) => rows.filter((row) => row.action === action).length;
  const stats: PipelineStats = {
    total: rows.length,
    valid: rows.length - countAction('invalid'),
    error: countAction('invalid'),
    warning: rows.filter((row) => row.issues.some((issue) => issue.severity === 'warning')).length,
    insert: countAction('insert'),
    update: countAction('update'),
    skip: countAction('skip'),
    duplicate_in_file: duplicateInFile,
    duplicate_in_db: duplicateInDb,
    similar_in_db: similarInDb,
    requirement_matched: requirementMatched,
    requirement_unmatched: requirementUnmatched,
  };
  return { rows, issues, stats, modules_to_create: [...modulesToCreate], unmatched_endpoints: [...unmatchedEndpoints] };
}

/* -------------------------------------------------------------- 提交与撤销 */

/** 用例扩展字段（存入 cases.custom） */
const EXTRA_KEYS = ['test_data', 'actual_result', 'test_status', 'tester', 'tested_at', 'remark', 'case_level', 'scenario', 'design_tech', 'smoke_test'];

function buildCustom(values: Record<string, any>): Record<string, string> {
  const custom: Record<string, string> = {};
  for (const key of EXTRA_KEYS) {
    const value = values[key];
    if (value === undefined || value === null) continue;
    const text = Array.isArray(value) ? value.join('、') : String(value).trim();
    if (text !== '') custom[key] = text;
  }
  return custom;
}

function safeParse(json: any): Record<string, any> {
  try {
    const value = JSON.parse(json || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

export interface CommitOptions extends PipelineContext {
  filename: string;
  sessionId?: string;
  operator: { id?: number; name: string };
}

/**
 * 按管线结果落库：错误行不写入（计入 failed），其余按 add / overwrite / skip 执行。
 * 整个写入在一个事务内完成，并登记批次以支持整体撤销。
 */
export async function commitParsedCases(rawRows: Record<string, any>[], options: CommitOptions): Promise<CommitOutcome> {
  const context = await loadDbContext(options.projectId);
  const result = await runPipeline(rawRows, options, context);
  const operatorName = options.operator.name;
  const insertedIds: number[] = [];
  const updatedSnapshots: Array<{ id: number; before: Record<string, any> }> = [];
  const createdModules: number[] = [];
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  let failed = 0;

  const now = () => new Date().toLocaleString('sv-SE').replace('T', ' ');

  let modulesBootstrapped = 0;
  let modulesBackfilled = 0;
  const tx = await asyncDb.tx(async (tx) => {
    // 项目还没有模块树时按「端 → 需求分类」自动建树：导入文件未带模块列也能归到业务模块
    modulesBootstrapped = (await bootstrapRequirementModulesInTx(tx, options.projectId, { onlyWhenEmpty: true, auditUser: operatorName })).created.length;
    const batchId = await insertImportBatch({
      projectId: options.projectId,
      sessionId: options.sessionId ?? null,
      filename: options.filename,
      total: result.stats.total,
      mapping: JSON.stringify(options.mapping || {}),
      createdBy: options.operator.id ?? null,
      createdByName: operatorName,
    }, tx);

    for (const row of result.rows) {
      if (row.action === 'invalid') {
        failed++;
        continue;
      }
      if (row.action === 'skip') {
        skipped++;
        continue;
      }
      const values = row.values;
      const moduleId = values.module ? await resolveOrCreateModule(options.projectId, values.module, context.moduleByKey, createdModules, tx) : null;
      const custom = buildCustom(values);
      const endpointIds = matchEndpoints(context.endpointIds, values.endpoints).ids;

      if (row.action === 'update' && row.existing_id) {
        const before = await findCaseSnapshotForImport(row.existing_id, tx) as Record<string, any>;
        await updateCaseFromImport({
          id: row.existing_id,
          external_id: null,
          project_id: options.projectId,
          module_id: values.module ? moduleId : (before?.module_id ?? null),
          requirement_point_id: values.requirement_point_id !== undefined ? values.requirement_point_id : (before?.requirement_point_id ?? null),
          title: values.title,
          priority: values.priority,
          type: values.type,
          tags: JSON.stringify(values.tags),
          precondition: values.precondition ?? '',
          steps: JSON.stringify(values.steps),
          expected: values.expected ?? '',
          author: values.author || operatorName,
          status: values.status || before?.status || 'active',
          custom: JSON.stringify({ ...safeParse(before?.custom), ...custom }),
          import_batch_id: batchId,
          updated_at: now(),
        }, tx);
        // 撤销快照须在覆盖前采集端点：晚于 setCaseEndpoints 读取会把导入值当作原始值，撤销后无法还原
        const beforeEndpoints = await caseEndpointIds(row.existing_id, tx);
        if (endpointIds.length) await replaceCaseEndpoints(row.existing_id, endpointIds, tx);
        updatedSnapshots.push({ id: row.existing_id, before: { ...before, endpoints: beforeEndpoints } });
        updated++;
        continue;
      }

      const caseId = await insertCaseFromImport({
        external_id: values.external_id || null,
        project_id: options.projectId,
        module_id: moduleId,
        requirement_point_id: values.requirement_point_id ?? null,
        title: values.title,
        priority: values.priority,
        type: values.type,
        tags: JSON.stringify(values.tags),
        precondition: values.precondition ?? '',
        steps: JSON.stringify(values.steps),
        expected: values.expected ?? '',
        author: values.author || operatorName,
        status: values.status || 'active',
        custom: JSON.stringify(custom),
        import_batch_id: batchId,
      }, tx);
      if (endpointIds.length) await replaceCaseEndpoints(caseId, endpointIds, tx);
      if (!values.external_id) await assignGeneratedCaseIdentifier(options.projectId, moduleId, caseId, tx);
      insertedIds.push(caseId);
      inserted++;
    }

    // 本批未提供模块列的用例：按所属需求点的端 + 分类回填到自动建好的模块
    modulesBackfilled = (await backfillCaseModulesFromPointsInTx(tx, options.projectId, {
      caseIds: [...insertedIds, ...updatedSnapshots.map((item) => item.id)],
    })).updated;
    await updateImportBatchResult({
      batchId,
      inserted,
      updated,
      skipped,
      failed,
      undoData: JSON.stringify({ inserted_ids: insertedIds, updated: updatedSnapshots, created_module_ids: createdModules }),
    }, tx);
    return batchId;
  });

  return { batch_id: tx, inserted, updated, skipped, failed, total: result.stats.total, modules_bootstrapped: modulesBootstrapped, modules_backfilled: modulesBackfilled };
}

/**
 * 撤销整个导入批次：删除本批新增（已有执行记录或缺陷关联的用例保留，只摘掉批次标记）、
 * 恢复被覆盖且其后未被改动过的用例、清理本批创建且已空置的模块。
 */
export async function undoImportBatch(batchId: number): Promise<UndoOutcome> {
  const batch = await findImportBatch(batchId);
  if (!batch) throw new Error('导入批次不存在');
  const undo = safeParse(batch.undo_data) as {
    inserted_ids?: number[];
    updated?: Array<{ id: number; before: Record<string, any> }>;
    created_module_ids?: number[];
  };
  let deleted = 0;
  let restored = 0;
  let retained = 0;
  let modulesRemoved = 0;

  await asyncDb.tx(async (tx) => {
    for (const rawId of undo.inserted_ids || []) {
      const id = Number(rawId);
      if (!(await caseExistsInImportBatch(id, batchId, tx))) continue;
      if (await caseHasExecRecords(id, tx) || await caseHasDefectLinks(id, tx)) {
        await clearCaseImportBatch(id, tx);
        retained++;
        continue;
      }
      await deleteCase(id, tx);
      deleted++;
    }

    for (const item of undo.updated || []) {
      const id = Number(item.id);
      const current = await findCaseUpdatedAtInImportBatch(id, batchId, tx);
      if (!current) continue;
      const before = item.before || {};
      // 覆盖后又被改过的用例不回滚，避免撤销把后续编辑一并抹掉
      if (current.updated_at !== before.updated_at) {
        await clearCaseImportBatch(id, tx);
        retained++;
        continue;
      }
      await restoreCaseFromImport({
        id,
        title: before.title,
        priority: before.priority,
        type: before.type,
        tags: before.tags,
        precondition: before.precondition,
        steps: before.steps,
        expected: before.expected,
        custom: before.custom,
        status: before.status,
        module_id: before.module_id,
        requirement_point_id: before.requirement_point_id ?? null,
        updated_at: before.updated_at,
      }, tx);
      await replaceCaseEndpoints(id, Array.isArray(before.endpoints) ? before.endpoints : [], tx);
      restored++;
    }

    for (const rawModuleId of undo.created_module_ids || []) {
      const moduleId = Number(rawModuleId);
      if (await moduleInUse(moduleId, tx) || await moduleHasChildren(moduleId, tx)) continue;
      await deleteModule(moduleId, tx);
      modulesRemoved++;
    }
  });

  return { deleted, restored, retained, modules_removed: modulesRemoved };
}
