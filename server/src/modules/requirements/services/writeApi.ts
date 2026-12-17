/**
 * requirementWrite 的 API 适配层：路由不持有数据库句柄，由本层绑定默认连接。
 * 用例语义与 requirementWrite 完全一致，仅补默认 database 参数。
 */
import { asyncDb } from '../../../db.js';
import {
  createRequirementDocument as createRequirementDocumentWithDatabase,
  createRequirementPoint as createRequirementPointWithDatabase,
  updateRequirementDocument as updateRequirementDocumentWithDatabase,
  updateRequirementPoint as updateRequirementPointWithDatabase,
  type RequirementActor,
} from './write.js';

export function createRequirementDocumentForRoute(input: Parameters<typeof createRequirementDocumentWithDatabase>[1], actor: RequirementActor) {
  return createRequirementDocumentWithDatabase(asyncDb, input, actor);
}

export function updateRequirementDocumentForRoute(
  requirementId: number,
  patch: Parameters<typeof updateRequirementDocumentWithDatabase>[2],
  actor: RequirementActor,
) {
  return updateRequirementDocumentWithDatabase(asyncDb, requirementId, patch, actor);
}

export function createRequirementPointForRoute(
  requirementId: number,
  input: Parameters<typeof createRequirementPointWithDatabase>[2],
  actor: RequirementActor,
) {
  return createRequirementPointWithDatabase(asyncDb, requirementId, input, actor);
}

export function updateRequirementPointForRoute(
  pointId: number,
  patch: Parameters<typeof updateRequirementPointWithDatabase>[2],
  actor: RequirementActor,
) {
  return updateRequirementPointWithDatabase(asyncDb, pointId, patch, actor);
}

export { RequirementWriteError, outlineSummary, rawContentInput, rawContentLimitError } from './write.js';
