/**
 * 用例模块 public API：显式具名导出（禁止 export *）。
 */
export type { CaseActor, CaseFieldChange } from './services/shared.js';
export {
  describeCaseValue, stepsText, toCaseFieldChanges, canEditCaseUser, logCaseAction, assertCaseRouteAccess,
} from './services/shared.js';
export { parseCaseFilter } from './services/query.js';
export { lastResultByVersion, listAllCases, queryCases, queryCaseIds, queryCaseNavList, type CaseFilter } from './services/filter.js';
export { queryCaseIdsFiltered, queryCasePage } from './repositories/caseQuery.js';
export {
  listCases, listCaseIds, listCaseNavItems, listCaseTags, listCaseAuthors, getCaseMeta,
  listFilterViews, createFilterView, updateFilterView, deleteFilterView,
  checkCaseTitle, listCaseDuplicates, listCaseBatchContent, bulkUpdateCaseStatus,
} from './services/query.js';
export {
  createCase, updateCaseForActor, clearCaseTrash, deleteCase, bulkDeleteCases,
  listDeletedCases, restoreCase, permanentDeleteCase,
} from './services/lifecycle.js';
export { listCaseComments, addCaseComment, listCaseActionLogs } from './services/comments.js';
export { getCaseDetail } from './services/detail.js';
export { importAiCasesForActor } from './services/importAi.js';
export { getCaseExecutability, runCaseExecutability } from './services/executability.js';
export { draftCaseImprovement, draftExecutionImprovement, applyCaseImprovement } from './services/improve.js';
export { transferCases } from './services/transfer.js';
export { CaseUpdateError, updateCase, bulkUpdateCases } from './services/update.js';
export {
  assignGeneratedCaseIdentifier,
  backfillCaseIdentifiers,
  backfillIdentifierCodes,
  buildCaseIdentifier,
  buildModuleCode,
  buildProjectCode,
  toIdentifierCode,
} from './services/caseIdentifier.js';
export {
  caseEndpointIds,
  endpointNamesByCaseIds,
  endpointNamesByIds,
  replaceCaseEndpoints,
  resolveEndpointTerms,
  roundInstancesByCaseIds,
  roundInstancesForCase,
  setCaseEndpoints,
} from './services/caseEndpoints.js';
export { normalizeSteps, sameSteps, splitSteps } from './services/caseSteps.js';
export {
  findExistingCasesForPoints,
  findTitleDuplicateHit,
  findTitleDuplicates,
} from './services/caseReuse.js';
export type { CaseSimilarityIndex, TextSimilarityFingerprint } from './services/caseSimilarity.js';
export {
  buildCaseSimilarityIndex,
  findSimilarCaseGroups,
  findSimilarCases,
  fingerprintSimilarity,
  normalizeSimilarityText,
  similarityFingerprint,
  type SimilarCaseHit,
} from './services/caseSimilarity.js';
export {
  CASE_GENERATION_TEMPLATE_KEY,
  activateTemplate,
  deleteTemplate,
  getCaseGenerationTemplateConfig,
  resolveActiveTemplate,
  saveTemplate,
  setCaseGenerationTemplateConfig,
  templateFingerprint,
  validateTemplatePayload,
  type CaseGenerationTemplate,
  type CaseGenerationTemplateConfig,
} from './services/caseGenerationTemplate.js';
export { countEnabledEndpoints, findCaseRowById, updateCaseRow } from './repositories/update.js';
export {
  ACTIVE_CASE_BY_ID_SQL,
  findActiveCaseById,
  findCaseProjectId,
  findCaseProjectsByIds,
  findProjectById,
  findRequirementPointDetail,
  insertCase,
  insertCaseComment,
  listAdminUserIds,
  listCaseEndpoints,
  listCaseTags as listCaseTagRows,
  listSystemAdminUserIds,
  listUserIdsByDisplayName,
  moveCasesToTrash,
  updateCasesStatusByIds,
} from './repositories/index.js';

// 用例导入管线（解析/模块归属/试算/提交/AI 导入）
export {
  buildMapping,
  cellText,
  collectFields,
  fillMergedHeaders,
  findTitleColumn,
  isExactTitleColumn,
  isKnownField,
  locateHeaderRow,
  mapPriority,
  mapPriorityDetail,
  mapSmoke,
  mapStatusDetail,
  mapTypeDetail,
  normalizeDateText,
  normalizeKey,
  normalizeModulePath,
  parseCsv,
  parseFile,
  parseJson,
  parseXlsx,
  parseYaml,
  splitEndpoints,
  splitTags,
  FIELD_LABELS,
  TARGET_FIELDS,
} from './services/caseImportParsing.js';
export type {
  CommitOutcome,
  ConflictStrategy,
  ImportIssue,
  ImportRow,
  ParsedFile,
  PipelineContext,
  PipelineResult,
  PipelineStats,
  RowAction,
  UndoOutcome,
} from './services/caseImportParsing.js';
export {
  findOrCreateModule,
  loadDbContext,
  matchEndpoints,
  matchRequirementRefs,
  resolveModuleId,
  resolveOrCreateModule,
} from './services/caseImportModules.js';
export type {
  DbContext,
} from './services/caseImportModules.js';
export {
  commitParsedCases,
  runPipeline,
  undoImportBatch,
} from './services/caseImport.js';
export type {
  CommitOptions,
} from './services/caseImport.js';
export {
  importAiCases,
} from './services/caseImportAi.js';
export type {
  AiCaseImportActor,
  AiCaseImportResult,
} from './services/caseImportAi.js';
export {
  updateImportBatchResult,
} from './repositories/caseImport.js';
export { CaseImportError } from './services/caseImportAi.js';
