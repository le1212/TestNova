/** Requirements module public API: use-case services/repositories consumed by AI, reports and MCP adapters; router is assembled by the composition root. */
export {
  markRequirementAnalysisStale,
  markRequirementPointsAnalysisStale,
  testPointReviewSourceHash,
} from './services/staleness.js';

// 需求点评论与访问校验（AI 工具）
export {
  findRequirementPointAccess,
  insertRequirementPointComment,
  listRequirementPointComments,
} from './repositories/comments.js';
// 需求点批量读模型（质量修复计划）
export { listRequirementPointsFullAsync } from './repositories/pointQueries.js';
// 需求点仓储（写入、归属、缓存、标题、影响面）
export {
  countRequirementDeleteImpact,
  findPointOwnerAsync,
  findRequirementPointPolishCacheAsync,
  findRequirementPointPolishContextAsync,
  insertRequirementPointFull,
  listRequirementPointsByIdsInProject,
  listRequirementPointsForScopeAsync,
  listRequirementPointTitles,
  nextRequirementPointSort,
  updateRequirementPointFull,
} from './repositories/points.js';
// 需求文档仓储（AI 读写、RAG、场景 E2E、修复计划缓存）
export {
  deleteOtherFixPlanCaches,
  findProjectRequirementRaw,
  findRequirementDetail,
  findRequirementForAudit,
  findRequirementProjectId,
  findRequirementRowAsync,
  findScenarioE2eSourceAsync,
  insertRequirementDocumentFull,
  listScenarioE2eItemsAsync,
  readFixPlanCache,
  upsertFixPlanCache,
} from './repositories/requirements.js';
// 需求提取范围
export { fillRequirementPointEndpointsAsync } from './services/pointEndpoints.js';
export { resolveExtractionScope, toScopedPoints } from './services/extractionScope.js';
// 需求模块五层归属
export { backfillCaseModulesFromPoints, bootstrapRequirementModules } from './services/modules.js';
// 需求点分析缓存协议（AI 能力）
export {
  analysisLocks,
  analysisSourceHash,
  completedAnalysis,
  normalizeRequirementAnalysis,
} from './services/pointAnalysis.js';
// 需求点润色缓存协议（AI 能力）
export {
  cacheUsable,
  completedPolish,
  isManualDoc,
  MAX_DESCRIPTION_CHARS,
  MAX_NOTE_CHARS,
  MAX_NOTES,
  MAX_SUMMARY_CHARS,
  POLISH_PROMPT_VERSION,
  polishLocks,
  polishSourceHash,
} from './services/pointPolish.js';
// 需求点端匹配与分类（迁移脚本外仅经公开面）
export {
  matchEndpointInText,
  normalizeCategory,
  type EndpointRef,
  type NormalizedCategory,
} from './services/pointMatch.js';
export { projectEndpointsAsync } from './services/pointNormalize.js';
// 业务场景与覆盖口径（报告/AI 生成）
export {
  buildScenarioCoverage,
  SCENARIO_KIND_LABELS,
  scenarioCoverageByProject,
  type ScenarioCoverage,
} from './services/scenarios.js';
// 需求写入用例入口（MCP）
export {
  createRequirementDocument,
  createRequirementPoint,
  RequirementWriteError,
  updateRequirementDocument,
  updateRequirementPoint,
} from './services/write.js';
// 需求点审查
export { auditRequirementPoints, isMetaPointTitle, normalizePointTitle } from './services/audit.js';
// 需求删除影响面
export { deleteRequirementDocument, requirementDeleteImpact } from './services/documentDeletion.js';
// 需求纠偏计划
export {
  applyFixPlan,
  buildFixPlan,
  validateFixPlanOp,
  type ExistingPoint,
  type FixOp,
} from './services/fixplan.js';
// 需求导入解析
export { parseMarkdownRequirements, parseRequirementCsv } from './services/import.js';
// 需求大纲
export { applyRequirementOutline } from './services/outline.js';
// 质量修复计划
export {
  buildQualityFixPlan,
  buildQualityFixPlanWithAudit,
  type QualityFixResolution,
} from './services/qualityFixPlan.js';
// 从需求点回构原文
export { buildRawFromPoints } from './services/rawFromPoints.js';
// 需求章节解析
export {
  locateSectionIds,
  normalizeSectionTitle,
  parseRequirementSections,
  sanitizeSectionContent,
  sanitizeSectionTitle,
  type ParsedRequirementSection,
} from './services/sections.js';
// 需求结构化
export {
  normalizeStructuredPoints,
  shardByChapter,
  structureRequirementDoc,
} from './services/structure.js';
// 需求点关联用例
export { linkCasesToRequirementPoint, MAX_LINK_CASES } from './services/pointCases.js';
