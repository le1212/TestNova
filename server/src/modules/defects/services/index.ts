/** 模块内 service barrel：仅供 routes 使用，避免 routes → public index → routes 形成环。 */
export * from './shared.js';
export * from './create.js';
export * from './lifecycle.js';
export * from './query.js';
export * from './integrations.js';
export * from './comments.js';
export * from './regression.js';
export * from './zentao.js';
export { syncFromZentao, syncToZentao } from './zentaoOrchestrator.js';
export type { SyncResult } from './zentaoOrchestrator.js';
export { getDefectDetail } from './detail.js';
export { projectCodePrefix, defectNoFromPrefix } from '../domain/fields.js';
export { statusLabel, severityLabel } from '../domain/labels.js';
export { now } from '../../../db.js';
