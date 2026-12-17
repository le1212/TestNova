/**
 * Prototypes module public API：原型导入/同步、需求草稿与一致性走查、端绑定。
 * 供适配层与组合根使用；会反向依赖需求域的编排服务也在这里，窄依赖请用 public.ts。
 */
export type { PrototypeActor, UploadedFileRef, PrototypeUploadInput } from './services/shared.js';
export {
  createLinkPrototype,
  deletePrototype,
  getBoardForImage,
  getPrototype,
  importDirectory,
  importFigma,
  listPrototypes,
  reimportVersionFromDirectory,
  reimportVersionFromZip,
  syncPrototype,
  updatePrototype,
  uploadPrototype,
} from './services/registry.js';
export { extractPoints } from './services/vision.js';
export { draftRequirement, latestDraftTask, planDraftRequirement } from './services/draftPlan.js';
export { confirmDraftRequirement } from './services/draftConfirm.js';
export { walkConsistency, latestConsistencyWalk } from './services/walk.js';
export { createLink, deleteLink, listLinks, updateLink } from './services/links.js';
export { contentTypeOf, resolveBoardFile } from './services/index.js';
export { clampAutoSyncHours, getAutoSyncHours, setAutoSyncHours, startPrototypeAutoSync } from './services/autoSync.js';
export { buildMergedDocument, planDraftMerge } from './services/docMerge.js';
export { autoBindPrototypeEndpoint, resolvePrototypeEndpoint, setPrototypeEndpoint } from './services/endpointBinding.js';
