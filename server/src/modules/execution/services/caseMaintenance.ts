/**
 * 执行期间维护用例内容。
 *
 * 执行页展示的是轮次创建时冻结的快照（round_cases.snapshot），直接改用例库不会改变当前轮次。
 * 本服务在人工确认后同时完成两件事：
 * 1. 更新用例库（title/precondition/steps/expected）；
 * 2. 可选同步当前轮次快照，且仅当该用例在本轮没有任何执行记录时允许——
 *    已执行实例必须保留当时的测试基线，不能被追溯改写。
 *
 * 返回原始旧值/新值，留痕格式化由路由按既有 case_action_logs 口径完成。
 */
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { parseJson } from '../../../lib/json.js';
import { normalizeSteps, sameSteps, splitSteps } from '../../cases/public.js';
import {
  applySuggestion,
  countExecRecords,
  countExecutedInstances,
  findCaseUpdatedAt,
  findLatestMaintenanceLog,
  findRoundCaseSnapshot,
  findRoundStatus,
  findSuggestionStatus,
  insertMaintenanceLog,
  markMaintenanceUndone,
  updateCaseContent,
  updateRoundCaseSnapshot,
} from '../repositories/write.js';
import { findCaseByIdAsync } from '../repositories/access.js';

export const MAX_CASE_TITLE_CHARS = 500;
export const MAX_CASE_TEXT_CHARS = 20_000;
export const MAX_CASE_STEPS = 200;
export const MAX_STEP_CHARS = 2_000;

export type MaintainedField = 'title' | 'precondition' | 'steps' | 'expected';

export interface MaintainedChange {
  field: MaintainedField;
  label: string;
  /** 旧值：title/precondition/expected 为文本，steps 为 JSON 数组文本 */
  old: string;
  /** 新值：同上 */
  new: string;
}

export interface MaintainExecutionCaseInput {
  roundId: number;
  caseId: number;
  title: unknown;
  precondition: unknown;
  steps: unknown;
  expected: unknown;
  syncRoundSnapshot: boolean;
  /** 页面加载时的用例 updated_at：防止覆盖他人的并发修改 */
  expectedUpdatedAt?: string | null;
  /** 执行页 AI 一键维护生成的草稿 id：保存成功后标记为已应用 */
  suggestionId?: number | null;
  appliedByUserId?: number | null;
  userName?: string | null;
}

export interface MaintainExecutionCaseResult {
  changes: MaintainedChange[];
  /** 本轮内容是否已与保存结果一致（同步允许时即使快照原本就一致也为 true） */
  snapshot_synced: boolean;
  /** 是否真的写了 round_cases.snapshot（审计用） */
  snapshot_written: boolean;
  /** 保存时是否消费了 AI 一键维护草稿 */
  suggestion_applied: boolean;
  /** 本轮已有执行结果的端实例数 */
  executed_instances: number;
  /** 本轮已有的执行记录数（含已删除当前状态的记录） */
  records: number;
  updated_at: string;
  /** 本次维护的撤销记录 id */
  maintenance_log_id: number;
}

export type ExecutionCaseMaintenanceCode =
  | 'round_not_found'
  | 'round_closed'
  | 'case_not_found'
  | 'case_not_in_round'
  | 'sync_not_allowed'
  | 'stale'
  | 'no_changes'
  | 'suggestion_not_found'
  | 'no_maintenance'
  | 'conflict'
  | 'invalid';

export class ExecutionCaseMaintenanceError extends Error {
  constructor(
    message: string,
    readonly code: ExecutionCaseMaintenanceCode,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'ExecutionCaseMaintenanceError';
  }
}

const FIELD_LABELS: Record<MaintainedField, string> = {
  title: '标题',
  precondition: '前置条件',
  steps: '测试步骤',
  expected: '预期结果',
};

function text(value: unknown): string {
  return String(value ?? '').trim();
}

/** 保留快照里的模块、优先级、标签等字段，只覆盖本次可维护的四个内容字段。 */
function buildNextSnapshot(
  existingSnapshot: string | null,
  caseRow: any,
  fields: { title: string; precondition: string; expected: string; steps: string[] }
): { snapshot: unknown; changed: boolean } {
  const parsed = parseJson<Record<string, unknown> | null>(existingSnapshot, null);
  const base = parsed && typeof parsed === 'object' && Object.keys(parsed).length
    ? parsed
    : {
      external_id: caseRow.external_id,
      title: caseRow.title,
      module_id: caseRow.module_id,
      priority: caseRow.priority,
      type: caseRow.type,
      tags: parseJson(caseRow.tags, []),
      precondition: caseRow.precondition,
      steps: parseJson(caseRow.steps, []),
      expected: caseRow.expected,
      custom: parseJson(caseRow.custom, {}),
      author: caseRow.author,
    };
  const changed = text(base.title) !== fields.title
    || text(base.precondition) !== fields.precondition
    || text(base.expected) !== fields.expected
    || !sameSteps(base.steps, fields.steps);
  return { snapshot: { ...base, ...fields }, changed };
}

/** 本轮该用例的执行事实：已执行端实例数与执行记录数（两者任一存在都禁止改快照）。 */
async function executionFacts(database: AsyncQueryable, roundId: number, caseId: number): Promise<{ executedInstances: number; records: number }> {
  return {
    executedInstances: await countExecutedInstances(roundId, caseId, database),
    records: await countExecRecords(roundId, caseId, database),
  };
}

/**
 * 更新用例库，并按需同步当前轮次快照。
 * 权限校验（execution.write + case.write + 负责人/管理员）由路由在调用前完成。
 */
export async function maintainExecutionCase(
  database: AsyncDatabase,
  input: MaintainExecutionCaseInput
): Promise<MaintainExecutionCaseResult> {
  const round = await findRoundStatus(input.roundId, database);
  if (!round) throw new ExecutionCaseMaintenanceError('轮次不存在', 'round_not_found');
  if (round.status !== 'running') {
    throw new ExecutionCaseMaintenanceError('轮次已关闭，不能再维护用例', 'round_closed');
  }

  const caseRow = await findCaseByIdAsync(input.caseId, database);
  if (!caseRow) throw new ExecutionCaseMaintenanceError('用例不存在或已删除', 'case_not_found');

  const roundCase = await findRoundCaseSnapshot(input.roundId, input.caseId, database);
  if (!roundCase) throw new ExecutionCaseMaintenanceError('该用例不在当前执行轮次范围内', 'case_not_in_round');

  const title = text(input.title);
  if (!title) throw new ExecutionCaseMaintenanceError('用例标题不能为空', 'invalid');
  if (title.length > MAX_CASE_TITLE_CHARS) {
    throw new ExecutionCaseMaintenanceError(`用例标题过长（最多 ${MAX_CASE_TITLE_CHARS} 字）`, 'invalid');
  }
  const precondition = text(input.precondition);
  const expected = text(input.expected);
  if (precondition.length > MAX_CASE_TEXT_CHARS || expected.length > MAX_CASE_TEXT_CHARS) {
    throw new ExecutionCaseMaintenanceError(`前置条件或预期结果过长（各最多 ${MAX_CASE_TEXT_CHARS} 字）`, 'invalid');
  }
  const steps = splitSteps(input.steps);
  if (steps.length > MAX_CASE_STEPS) {
    throw new ExecutionCaseMaintenanceError(`测试步骤最多 ${MAX_CASE_STEPS} 条`, 'invalid');
  }
  if (steps.some((step) => step.length > MAX_STEP_CHARS)) {
    throw new ExecutionCaseMaintenanceError(`单条测试步骤最多 ${MAX_STEP_CHARS} 字`, 'invalid');
  }

  if (input.expectedUpdatedAt && String(input.expectedUpdatedAt) !== String(caseRow.updated_at)) {
    throw new ExecutionCaseMaintenanceError('用例已被其他人修改，请刷新后重试', 'stale', {
      current_updated_at: caseRow.updated_at,
    });
  }

  const { executedInstances, records } = await executionFacts(database, input.roundId, input.caseId);
  if (input.syncRoundSnapshot && (executedInstances > 0 || records > 0)) {
    throw new ExecutionCaseMaintenanceError(
      '该用例在本轮已有执行记录，不能同步轮次快照；可仅更新用例库，修改从下一轮生效',
      'sync_not_allowed',
      { executed_instances: executedInstances, records }
    );
  }

  const changes: MaintainedChange[] = [];
  const pushChange = (field: MaintainedField, oldValue: string, newValue: string) => {
    if (oldValue === newValue) return;
    changes.push({ field, label: FIELD_LABELS[field], old: oldValue, new: newValue });
  };
  pushChange('title', String(caseRow.title || ''), title);
  pushChange('precondition', String(caseRow.precondition || '').trim(), precondition);
  pushChange('expected', String(caseRow.expected || '').trim(), expected);
  if (!sameSteps(caseRow.steps, steps)) {
    changes.push({
      field: 'steps',
      label: FIELD_LABELS.steps,
      old: String(caseRow.steps || '[]'),
      new: JSON.stringify(steps),
    });
  }

  const nextSnapshot = buildNextSnapshot(roundCase.snapshot, caseRow, { title, precondition, expected, steps });
  if (!changes.length && !(input.syncRoundSnapshot && nextSnapshot.changed)) {
    throw new ExecutionCaseMaintenanceError('内容没有变化，无需保存', 'no_changes');
  }
  if (input.suggestionId) {
    const suggestion = await findSuggestionStatus(input.suggestionId, input.caseId, database);
    if (!suggestion || suggestion.status !== 'draft') {
      throw new ExecutionCaseMaintenanceError('AI 改进稿不存在或已被应用，请刷新后重试', 'suggestion_not_found');
    }
  }

  const beforeContent = {
    title: String(caseRow.title || ''),
    precondition: String(caseRow.precondition || '').trim(),
    steps: normalizeSteps(caseRow.steps),
    expected: String(caseRow.expected || '').trim(),
  };
  const afterContent = { title, precondition, steps, expected };
  const beforeSnapshot = parseJson<unknown>(roundCase.snapshot, null);
  const afterSnapshot = input.syncRoundSnapshot ? nextSnapshot.snapshot : beforeSnapshot;

  let updatedAt = String(caseRow.updated_at || '');
  let snapshotWritten = false;
  let maintenanceLogId = 0;
  await database.tx(async (tx) => {
    // 事务内复核：外层校验到写入之间可能被他人修改/提交执行结果
    if (input.expectedUpdatedAt) {
      const fresh = await findCaseUpdatedAt(input.caseId, tx);
      if (String(fresh?.updated_at || '') !== String(input.expectedUpdatedAt)) {
        throw new ExecutionCaseMaintenanceError('用例已被其他人修改，请刷新后重试', 'stale', {
          current_updated_at: fresh?.updated_at ?? null,
        });
      }
    }
    if (input.syncRoundSnapshot) {
      const latest = await executionFacts(tx, input.roundId, input.caseId);
      if (latest.executedInstances > 0 || latest.records > 0) {
        throw new ExecutionCaseMaintenanceError(
          '该用例在本轮已有执行记录，不能同步轮次快照；可仅更新用例库，修改从下一轮生效',
          'sync_not_allowed',
          { executed_instances: latest.executedInstances, records: latest.records }
        );
      }
    }
    if (changes.length) {
      await updateCaseContent(input.caseId, {
        title,
        precondition,
        steps: JSON.stringify(steps),
        expected,
      }, tx);
      const row = await findCaseUpdatedAt(input.caseId, tx);
      updatedAt = String(row!.updated_at);
    }
    if (input.syncRoundSnapshot && nextSnapshot.changed) {
      await updateRoundCaseSnapshot(input.roundId, input.caseId, JSON.stringify(nextSnapshot.snapshot), tx);
      snapshotWritten = true;
    }
    if (input.suggestionId) {
      const updated = await applySuggestion(input.suggestionId, input.caseId, input.appliedByUserId ?? null, tx);
      if (updated === 0) {
        throw new ExecutionCaseMaintenanceError('AI 改进稿不存在或已被应用，请刷新后重试', 'suggestion_not_found');
      }
    }
    maintenanceLogId = await insertMaintenanceLog({
      roundId: input.roundId,
      caseId: input.caseId,
      userId: input.appliedByUserId ?? null,
      userName: input.userName ?? '',
      beforeJson: JSON.stringify({ case: beforeContent, snapshot: beforeSnapshot }),
      afterJson: JSON.stringify({ case: afterContent, snapshot: afterSnapshot }),
      snapshotSynced: input.syncRoundSnapshot,
      snapshotWritten,
      suggestionId: input.suggestionId ?? null,
    }, tx);
  });

  return {
    changes,
    snapshot_synced: input.syncRoundSnapshot,
    snapshot_written: snapshotWritten,
    suggestion_applied: Boolean(input.suggestionId),
    executed_instances: executedInstances,
    records,
    updated_at: updatedAt,
    maintenance_log_id: maintenanceLogId,
  };
}

export interface MaintenanceLogSummary {
  id: number;
  user_name: string;
  created_at: string;
  snapshot_synced: boolean;
  suggestion_id: number | null;
}

export interface MaintenanceStatus {
  can_undo: boolean;
  last: MaintenanceLogSummary | null;
  /** 不能自动撤销的原因；can_undo 为 true 时为 null */
  conflict: string | null;
}

export interface UndoMaintenanceResult {
  changes: MaintainedChange[];
  restored: {
    title: string;
    precondition: string;
    steps: string[];
    expected: string;
  };
  snapshot_restored: boolean;
  maintenance_log_id: number;
  updated_at: string;
}

interface CaseContent {
  title: string;
  precondition: string;
  steps: string[];
  expected: string;
}

interface MaintenanceLogRow {
  id: number;
  before_json: string;
  after_json: string;
  user_name: string;
  created_at: string;
  snapshot_synced: number;
  suggestion_id: number | null;
}

function parseCaseContent(value: unknown): CaseContent | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  return {
    title: String(raw.title ?? ''),
    precondition: String(raw.precondition ?? '').trim(),
    steps: normalizeSteps(raw.steps),
    expected: String(raw.expected ?? '').trim(),
  };
}

function parseLogPayload(json: string): { case: CaseContent | null; snapshot: unknown } {
  const parsed = parseJson<Record<string, unknown>>(json, {});
  return { case: parseCaseContent(parsed?.case), snapshot: parsed?.snapshot ?? null };
}

function sameContent(left: CaseContent | null, right: CaseContent | null): boolean {
  if (!left || !right) return false;
  return left.title.trim() === right.title.trim()
    && left.precondition.trim() === right.precondition.trim()
    && left.expected.trim() === right.expected.trim()
    && sameSteps(left.steps, right.steps);
}

function caseContentFromRow(row: any): CaseContent {
  return {
    title: String(row.title || ''),
    precondition: String(row.precondition || '').trim(),
    steps: normalizeSteps(row.steps),
    expected: String(row.expected || '').trim(),
  };
}

function latestMaintenanceLog(database: AsyncQueryable, roundId: number, caseId: number): Promise<MaintenanceLogRow | undefined> {
  return findLatestMaintenanceLog(roundId, caseId, database);
}

/** 查询最近一次维护能否撤销：内容被他人改过、快照被改过或轮次已关闭时给出原因。 */
export async function getMaintenanceStatus(database: AsyncQueryable, roundId: number, caseId: number): Promise<MaintenanceStatus> {
  const log = await latestMaintenanceLog(database, roundId, caseId);
  if (!log) return { can_undo: false, last: null, conflict: null };
  const last: MaintenanceLogSummary = {
    id: Number(log.id),
    user_name: log.user_name,
    created_at: log.created_at,
    snapshot_synced: Boolean(log.snapshot_synced),
    suggestion_id: log.suggestion_id ?? null,
  };
  const round = await findRoundStatus(roundId, database);
  if (!round) return { can_undo: false, last, conflict: '轮次不存在' };
  if (round.status !== 'running') return { can_undo: false, last, conflict: '轮次已关闭，不能撤销本轮维护' };
  const caseRow = await findCaseByIdAsync(caseId, database);
  if (!caseRow) return { can_undo: false, last, conflict: '用例不存在或已删除' };
  const after = parseLogPayload(log.after_json);
  if (!sameContent(caseContentFromRow(caseRow), after.case)) {
    return { can_undo: false, last, conflict: '用例在维护后已被修改，不能自动撤销' };
  }
  if (log.snapshot_synced) {
    const roundCase = await findRoundCaseSnapshot(roundId, caseId, database);
    if (!roundCase) return { can_undo: false, last, conflict: '本轮快照记录不存在，不能自动撤销' };
    const currentSnapshot = parseJson<unknown>(roundCase.snapshot, null);
    if (!sameContent(parseCaseContent(currentSnapshot), parseCaseContent(after.snapshot))) {
      return { can_undo: false, last, conflict: '本轮快照已被其他操作修改，不能自动撤销' };
    }
  }
  return { can_undo: true, last, conflict: null };
}

/** 撤销最近一次维护：恢复用例库内容，并在上次同步过快照时恢复轮次快照。 */
export async function undoExecutionCaseMaintenance(
  database: AsyncDatabase,
  input: { roundId: number; caseId: number; userId?: number | null; userName?: string | null }
): Promise<UndoMaintenanceResult> {
  const status = await getMaintenanceStatus(database, input.roundId, input.caseId);
  if (!status.last) throw new ExecutionCaseMaintenanceError('没有可撤销的维护记录', 'no_maintenance');
  if (!status.can_undo) throw new ExecutionCaseMaintenanceError(status.conflict || '当前维护不能撤销', 'conflict');

  const log = (await latestMaintenanceLog(database, input.roundId, input.caseId))!;
  const before = parseLogPayload(log.before_json);
  if (!before.case) throw new ExecutionCaseMaintenanceError('维护记录损坏，无法撤销', 'conflict');
  if (log.snapshot_synced && before.snapshot == null) {
    throw new ExecutionCaseMaintenanceError('维护前的轮次快照缺失，无法撤销', 'conflict');
  }
  const caseRow = await findCaseByIdAsync(input.caseId, database);
  const current = caseContentFromRow(caseRow);
  const changes: MaintainedChange[] = [];
  const pushChange = (field: MaintainedField, oldValue: string, newValue: string) => {
    if (oldValue === newValue) return;
    changes.push({ field, label: FIELD_LABELS[field], old: oldValue, new: newValue });
  };
  pushChange('title', current.title, before.case.title);
  pushChange('precondition', current.precondition, before.case.precondition);
  pushChange('expected', current.expected, before.case.expected);
  if (!sameSteps(current.steps, before.case.steps)) {
    changes.push({
      field: 'steps',
      label: FIELD_LABELS.steps,
      old: JSON.stringify(current.steps),
      new: JSON.stringify(before.case.steps),
    });
  }

  let updatedAt = String(caseRow.updated_at || '');
  await database.tx(async (tx) => {
    // 事务内复核：避免状态查询与写入之间被他人修改
    const freshCase = await findCaseByIdAsync(input.caseId, tx);
    if (!freshCase || !sameContent(caseContentFromRow(freshCase), current)) {
      throw new ExecutionCaseMaintenanceError('用例在撤销前已被修改，请刷新后重试', 'conflict');
    }
    if (log.snapshot_synced) {
      const freshSnapshot = await findRoundCaseSnapshot(input.roundId, input.caseId, tx);
      const after = parseLogPayload(log.after_json);
      if (!freshSnapshot || !sameContent(parseCaseContent(parseJson(freshSnapshot.snapshot, null)), parseCaseContent(after.snapshot))) {
        throw new ExecutionCaseMaintenanceError('本轮快照在撤销前已被修改，请刷新后重试', 'conflict');
      }
    }
    await updateCaseContent(input.caseId, {
      title: before.case!.title,
      precondition: before.case!.precondition,
      steps: JSON.stringify(before.case!.steps),
      expected: before.case!.expected,
    }, tx);
    const row = await findCaseUpdatedAt(input.caseId, tx);
    updatedAt = String(row!.updated_at);
    if (log.snapshot_synced) {
      await updateRoundCaseSnapshot(input.roundId, input.caseId, JSON.stringify(before.snapshot), tx);
    }
    await markMaintenanceUndone(log.id, input.userId ?? null, tx);
  });

  return {
    changes,
    restored: before.case,
    snapshot_restored: Boolean(log.snapshot_synced),
    maintenance_log_id: Number(log.id),
    updated_at: updatedAt,
  };
}
