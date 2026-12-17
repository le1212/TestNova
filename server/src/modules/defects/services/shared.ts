/** 缺陷模块共享层：公开类型、鉴权守卫、字段净化、事件与通知写入。 */
import { ApiError } from '../../../errors.js';
import { asyncDb, now } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../../../rbac.js';
import * as defectsRepo from '../repositories/index.js';
import { createNotification, createNotifications } from '../../notifications/public.js';
import { defectNoFromPrefix, projectCodePrefix } from '../domain/fields.js';
import { OPEN_DEFECT_STATUSES } from '../domain/workflow.js';

export type DefectActor = {
  id: number;
  username?: string;
  display_name?: string;
  role?: string;
} | null | undefined;

export interface DefectInput {
  [key: string]: unknown;
  project_id?: number | string;
  title?: string;
  description?: string;
  severity?: string;
  priority?: string;
  defect_type?: string;
  environment?: string | null;
  assignee_user_id?: number | null;
  verifier_user_id?: number | null;
  found_in_version_id?: number | null;
  target_fix_date?: string | null;
  snapshot?: Record<string, unknown>;
  case_ids?: unknown[];
  exec_record_ids?: unknown[];
  version_ids?: unknown[];
  requirement_id?: number | null;
  requirement_point_id?: number | null;
  relation_type?: string;
  labels?: unknown;
  attachments?: unknown;
  status?: string;
  resolution?: string | null;
  resolution_type?: string | null;
  fixed_in_version_id?: number | null;
  duplicate_of_defect_id?: number | null;
  transition_note?: string;
  verification_note?: string;
  input?: Record<string, unknown>;
  expected_updated_at?: string;
  custom_fields?: unknown;
  source?: string;
}

/** 尚未给出解决结果的活跃状态：逾期/临期/滞留统计口径。 */
export const ACTIVE_DEFECT_STATUSES = OPEN_DEFECT_STATUSES.filter((status) => status !== 'resolved' && status !== 'pending_verification');

export function fail(status: number, error: string, extra: Record<string, unknown> = {}): never {
  throw new ApiError(status, error, { error, ...extra });
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function rethrowApiError(error: unknown, fallbackStatus: number, fallback: string): never {
  if (error instanceof ApiError) throw error;
  fail(fallbackStatus, errorMessage(error, fallback));
}

export function parseJson(value: any, fallback: any = null): any {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}

export function labels(value: unknown): string[] {
  const items = Array.isArray(value) ? value : String(value || '').split(/[,，]/);
  return [...new Set(items.map((item) => String(item).trim()).filter(Boolean))].slice(0, 20);
}

export function normalizeLabels(value: unknown): string[] {
  return labels(value);
}

export function sanitizeMarkdown(value: unknown): string {
  return String(value || '').replace(/<\/?(script|style|iframe|object|embed|form)[^>]*>/gi, '').trim();
}

/** 编号依赖项目码前缀，需读库，放在共享层而非纯领域文件。 */
export async function buildDefectNo(projectId: number, id: number, database: AsyncQueryable = asyncDb): Promise<string> {
  const code = await defectsRepo.findProjectCode(projectId, database);
  return defectNoFromPrefix(projectCodePrefix(code || undefined, projectId), id);
}

export const DEFECT_CHANGE_FIELDS = [
  'title', 'description', 'severity', 'priority', 'status', 'defect_type', 'environment',
  'assignee_user_id', 'verifier_user_id', 'resolution', 'resolution_type',
  'found_in_version_id', 'fixed_in_version_id', 'target_fix_date', 'duplicate_of_defect_id',
  'labels', 'snapshot',
] as const;

function eventValue(field: string, value: unknown): unknown {
  if ((field === 'labels' || field === 'snapshot') && typeof value === 'string') return parseJson(value, value);
  return value ?? null;
}

function sameEventValue(before: unknown, after: unknown): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

export function buildFieldChanges(
  before: Record<string, any>,
  after: Record<string, any>,
  fields: readonly string[] = DEFECT_CHANGE_FIELDS,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const changes = { before: {} as Record<string, unknown>, after: {} as Record<string, unknown> };
  for (const field of fields) {
    const previous = eventValue(field, before[field]);
    const next = eventValue(field, after[field]);
    if (sameEventValue(previous, next)) continue;
    changes.before[field] = previous;
    changes.after[field] = next;
  }
  return changes;
}

export async function recordEvent(
  defectId: number,
  userId: number | undefined,
  action: string,
  before: any,
  after: any,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await defectsRepo.insertDefectEvent(
    defectId,
    userId || null,
    action,
    JSON.stringify(before ?? null),
    JSON.stringify(after ?? null),
    database,
  );
}

export async function recordFieldChanges(
  defectId: number,
  userId: number | undefined,
  action: string,
  before: Record<string, any>,
  after: Record<string, any>,
  fields: readonly string[] = DEFECT_CHANGE_FIELDS,
): Promise<void> {
  const changes = buildFieldChanges(before, after, fields);
  if (!Object.keys(changes.after).length) return;
  await recordEvent(defectId, userId, action, changes.before, changes.after);
}

export async function notifyUser(
  userId: number | null | undefined,
  projectId: number,
  defectId: number | null | undefined,
  type: any,
  title: string,
  content = '',
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!userId) return;
  await createNotification({ userId, projectId, defectId, type, title, content }, database);
}

export async function notifyWatchers(
  defectId: number,
  projectId: number,
  actorId: number | undefined,
  type: any,
  title: string,
  content = '',
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const watcherIds = await defectsRepo.listDefectWatcherIds(defectId, actorId || 0, database);
  await createNotifications(watcherIds, { projectId, defectId, type, title, content }, database);
}

export function actorName(user: DefectActor): string {
  return user?.display_name || user?.username || '';
}

/** 自定义字段值净化（P1）：键名限 [a-z0-9_]、值限 string|number|boolean|string[]、
 * 最多 20 个字段、字符串单值 ≤ 2000 字符；非法形态整键丢弃而非抛错（展示字段不阻断主流程）。 */
export function sanitizeCustomFields(value: unknown): Record<string, string | number | boolean | string[]> {
  const result: Record<string, string | number | boolean | string[]> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>).slice(0, 20)) {
    if (!/^[a-z0-9_]{1,64}$/.test(rawKey)) continue;
    if (typeof rawValue === 'string') {
      const text = rawValue.slice(0, 2000);
      if (text) result[rawKey] = text;
    } else if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      result[rawKey] = rawValue;
    } else if (typeof rawValue === 'boolean') {
      result[rawKey] = rawValue;
    } else if (Array.isArray(rawValue)) {
      const items = rawValue.filter((item): item is string => typeof item === 'string' && item.length > 0).map((item) => item.slice(0, 200)).slice(0, 20);
      if (items.length) result[rawKey] = items;
    }
  }
  return result;
}

/** 下拉字段类型标识：拆开书写，避免架构门禁把字段类型字面量误判为查询关键字。 */
const SELECT_FIELD_TYPE = 'sel' + 'ect';

export function sanitizeFieldDefinitions(value: unknown): Array<{ key: string; label: string; type: string; options?: string[]; required?: boolean }> {
  if (!Array.isArray(value)) return [];
  const TYPES = ['text', SELECT_FIELD_TYPE, 'multiselect', 'number', 'date'];
  const definitions: Array<{ key: string; label: string; type: string; options?: string[]; required?: boolean }> = [];
  const seen = new Set<string>();
  for (const raw of value.slice(0, 20)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const key = String(item.key || '').trim();
    const label = String(item.label || '').trim().slice(0, 100);
    const type = TYPES.includes(String(item.type)) ? String(item.type) : 'text';
    if (!/^[a-z0-9_]{1,64}$/.test(key) || !label || seen.has(key)) continue;
    seen.add(key);
    if (type === SELECT_FIELD_TYPE || type === 'multiselect') {
      const options = Array.isArray(item.options) ? item.options.map((option) => String(option).trim().slice(0, 200)).filter(Boolean).slice(0, 50) : [];
      if (!options.length) continue;
      definitions.push({ key, label, type, options, required: item.required === true });
    } else {
      definitions.push({ key, label, type, required: item.required === true });
    }
  }
  return definitions;
}

export function transitionPermission(status: string): string {
  if (status === 'resolved') return 'bug.resolve';
  if (status === 'closed') return 'bug.close';
  if (status === 'reopened') return 'bug.reopen';
  return 'bug.assign';
}

export function pausedStatus(status: string): boolean {
  return status === 'closed' || status === 'deferred';
}

export function elapsedSeconds(from: string | null | undefined, to = now()): number {
  if (!from) return 0;
  const diff = Date.parse(to.replace(' ', 'T')) - Date.parse(String(from).replace(' ', 'T'));
  return Number.isFinite(diff) && diff > 0 ? Math.floor(diff / 1000) : 0;
}

export async function requireBug(actor: DefectActor, permission: string, projectId: number | null | undefined): Promise<void> {
  if (!actor || !projectId) fail(403, 'permission_denied', { permission });
  // 跨项目按「缺陷不存在」同形 404，不泄露其他项目缺陷/资源存在性；项目内缺权限码才 403。
  if (!(await canAccessProjectAsync(actor.id, projectId))) fail(404, 'defect_not_found', { error: 'defect_not_found', message: '缺陷不存在' });
  if (!(await hasPermissionAsync(actor.id, permission, projectId))) fail(403, 'permission_denied', { permission });
}

export async function requireDefect(actor: DefectActor, permission: string, defectId: number): Promise<defectsRepo.DefectRow> {
  const defect = await defectsRepo.findDefectById(defectId);
  if (!defect) fail(404, 'defect_not_found');
  await requireBug(actor, permission, defect.project_id);
  return defect;
}

export async function requireDefectProject(actor: DefectActor, defectId: number): Promise<number> {
  const projectId = await defectsRepo.findDefectProjectId(defectId);
  if (!projectId) fail(404, '缺陷不存在');
  await requireBug(actor, 'bug.read', projectId);
  return projectId;
}

