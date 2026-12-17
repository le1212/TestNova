/** Cases 窄契约：供 AI 写入工具按行更新用例，供全局标识服务读写项目/模块/用例标识，不暴露服务与路由。 */
export { updateCaseRow } from './repositories/update.js';
export type { CaseUpdateFields } from './repositories/update.js';
export {
  assignCaseExternalIdIfEmpty,
  findModuleIdentifier,
  findProjectIdentifier,
  listCaseIdentifiers,
  listModuleIdentifiers,
  listProjectIdentifiers,
  updateCaseExternalId,
  updateProjectCode,
} from './repositories/identifier.js';
export type {
  CaseIdentifierRow,
  ModuleIdentifierRow,
  ProjectIdentifierRow,
} from './repositories/identifier.js';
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
export { ACTIVE_CASE_BY_ID_SQL } from './repositories/detail.js';
