/**
 * 缺陷模块 public API：显式具名导出（禁止 export *）。
 * 模块外（路由、AI/MCP/Bot 适配层、测试）只能从这里取用例与契约。
 */
export type { DefectActor, DefectInput } from './services/shared.js';
export {
  parseJson,
  labels,
  normalizeLabels,
  sanitizeMarkdown,
  sanitizeCustomFields,
  buildFieldChanges,
  recordEvent,
  recordFieldChanges,
  notifyUser,
  notifyWatchers,
  actorName,
  buildDefectNo,
  DEFECT_CHANGE_FIELDS,
} from './services/shared.js';
export { projectCodePrefix, defectNoFromPrefix } from './domain/fields.js';
export {
  DEFECT_STATUS_FLOW,
  FAST_CLOSE_STATUSES,
  FAST_CLOSE_RESOLUTION_TYPES,
  RESOLUTION_TYPES,
  OPEN_DEFECT_STATUSES,
  resolveVerifierId,
  validateDefectTransition,
  validateNodeInput,
  dueState,
  isOpenDefect,
  priorityRank,
} from './domain/workflow.js';
export type { TransitionInput } from './domain/workflow.js';
export { statusLabel, severityLabel } from './domain/labels.js';
export { buildDefectSnapshot } from './domain/snapshot.js';
export type { DefectSnapshotInput } from './domain/snapshot.js';
export { getDefectDetail } from './services/detail.js';
export {
  createDefect,
  getDefectFromExecutionPreview,
  createDefectFromExecution,
} from './services/create.js';
export {
  getDefectForActor,
  getDefectNeighbors,
  patchDefect,
  transitionDefectRoute,
  transitionDefect,
  batchUpdateDefects,
  batchTransitionDefects,
  mergeDefects,
  addDefectSubscribers,
  getDefectLinkOptions,
  getDefectSla,
  getDefectAudit,
  getDefectFlow,
  getQualityGate,
  getDefectWatchers,
  addDefectWatcher,
  removeDefectWatcher,
  deleteDefect,
  restoreDefect,
  uploadDefectAttachment,
  deleteDefectAttachment,
} from './services/lifecycle.js';
export {
  getDefectMeta,
  createDefectTemplate,
  updateDefectTemplate,
  deleteDefectTemplate,
  getDefectOverview,
  getDefectBoard,
  listDefectViews,
  getDefectAnalytics,
  createDefectView,
  updateDefectView,
  deleteDefectView,
  findDuplicateDefects,
  listDefects,
  exportDefects,
  listDefectComments,
  addDefectCommentForActor,
  addDefectLink,
  removeDefectLink,
} from './services/query.js';
export {
  getSharedDefect,
  verifySharedDefect,
  listDefectShares,
  createDefectShare,
  revokeDefectShare,
  getZentaoConnection,
  saveZentaoConnection,
  testZentaoConnectionForActor,
  deleteZentaoConnectionForActor,
  syncZentaoPull,
  syncZentaoPush,
  readDefectAiSummary,
  generateDefectAiSummary,
  draftDefectAi,
  applyDefectAiSuggestion,
  getDefectQualityCheck,
  runDefectQualityCheck,
  getDefectRegressionCases,
  createDefectRegression,
  getDefectRegressionRounds,
} from './services/integrations.js';
export { addDefectComment, COMMENT_ATTACHMENT_LIMIT, DefectCommentError } from './services/comments.js';
export {
  createDefectRegressionRound,
  listDefectRegressionRounds,
  regressionEligibleCases,
  notifyRegressionRelatedUsers,
} from './services/regression.js';
export { testZentaoConnection, mapZentaoBug, RESOLUTION_MAP } from './services/zentao.js';
export { now } from '../../db.js';
export {
  buildDefectMapping,
  buildDefectTemplate,
  commitDefects,
  defectExportRows,
  DEFECT_FIELD_LABELS,
  loadDefectDbContext,
  mapDefectResolution,
  mapDefectSeverity,
  mapDefectStatus,
  mapDefectType,
  parseDefectFile,
  parseReproSteps,
  runDefectPipeline,
  undoDefectImportBatch,
} from './services/defectImport.js';
export type { DefectCommitOutcome } from './services/defectImport.js';
export {
  caseExistsInProject,
  defectListWhere,
  execRecordExistsInProject,
  findDefectById,
  findDefectInProject,
  findDefectProjectId,
  insertDefectCase,
  insertDefectExecRecord,
  insertDefectVersion,
  insertWatcher,
  listDefectBatchStates,
  listDefectTemplates,
  listDefectWatcherIds,
  listDefectWatchers,
  listProjectModules,
  mergeDefectLinks,
  versionExistsInProject,
  type DefectListFilters,
} from './services/contracts.js';
