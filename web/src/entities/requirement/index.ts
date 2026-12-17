/** 需求实体 public API：类型、展示映射、章节解析、AI 客户端与共享展示组件。 */
export type {
  RequirementPriority,
  RequirementPointStatus,
  RequirementDocument,
  RequirementDeleteImpact,
  RequirementDeleteResult,
  RequirementPoint,
  RequirementComment,
  LinkedCase,
  TestPoint,
  PersistedTestPoint,
  TestPointReview,
  PersistedTestPointReview,
  GeneratedCase,
  ExistingCaseBrief,
  PointExistingCases,
  CasePrecheck,
  CaseTitleDuplicate,
  RequirementPointInput,
  RequirementImportPreview,
  RequirementOutlineSummary,
  RequirementOutlineHeading,
  RequirementOutlinePreview,
  RequirementDocumentForm,
  RequirementPointForm,
  AnnotationColor,
  RequirementAnnotationAttachment,
  RequirementAnnotation,
  AnnotationComment,
  ScenarioKind,
  RequirementScenarioItem,
  RequirementScenario,
  ScenarioDraftStep,
  ScenarioDraft,
  ScenarioOverview,
  ScenarioE2eBatchProgress,
  ScenarioE2eBatchFailure,
  ScenarioE2eBatchTask,
  ScenarioExtractionProgress,
  ScenarioExtractionTask,
  QualitySeverity,
  QualityIssueType,
  QualityIssue,
  AuditReport,
  RequirementAuditResponse,
  StructuredPoint,
  StructureResult,
  FixOpType,
  FixOpFields,
  FixOp,
  FixPlanSummary,
  FixPlan,
  QualityFixPlanResponse,
  ApplyPlanResult,
  CaseGenerationTaskView,
} from './model/types';

export { PRIORITY_COLOR, PRIORITY_OPTIONS, STATUS_MAP } from './config/constants';
export { parseRequirementSections } from './lib/sections';
export type { ReaderSection } from './lib/sections';
export { renderMarkdownLite } from './lib/markdownLite';
export { setWorkbenchUnsaved, hasUnsavedWorkbench } from './model/workbenchDirty';
export { duplicateHint, markDuplicateCases } from './api/caseReuse';
export { clientRequestId, generationErrorText } from './api/caseGeneration';
export { generateDocSummary, readDocSummary } from './api/docSummary';
export { readRequirementAudit } from './api/audit';
export {
  cancelExtractionTask,
  consumeExtractionTask,
  readExtractionTask,
  readLatestExtractionTask,
  startPointExtraction,
  startProtoExtraction,
} from './api/extraction';
export {
  applyPointPolish,
  createPointComment,
  linkPointCases,
  listAllRequirementPoints,
  listPointCaseRows,
  listRequirementDocsLite,
  listPointComments,
  readPointAiAnalysis,
  readPointPolish,
  runPointAiAnalysis,
  runPointPolish,
} from './api/points';
export type { LinkCasesResult } from './api/points';
export {
  cancelGenerationTask,
  consumeGenerationTask,
  importGeneratedCases,
  readCaseGenerationTemplates,
  readGenerationTask,
  readGenerationTaskWithPoints,
  readLatestGenerationTask,
  readProjectModules,
  retryUncoveredGeneration,
  startPointCaseGeneration,
  startRequirementCaseGeneration,
} from './api/generation';
export type { GenerationTaskStartResult } from './api/generation';
export { endpointAssignNote, moduleAssignNote } from './api/caseImport';
export type { EndpointAssignStats, ModuleAssignStats } from './api/caseImport';
export { default as AiSections } from './ui/AiSections';
export type { AiSection } from './ui/AiSections';
