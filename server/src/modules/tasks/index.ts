/** Tasks module public API：测试点/场景/用例/接口用例生成的后台任务与检查点，供 AI 能力与路由编排复用。 */
export {
  getExtractionTask,
} from './services/extractionTaskRuntime.js';
export {
  createScenarioE2eBatchTask,
  createScenarioExtractionTask,
  getLatestScenarioE2eBatchTask,
  getLatestScenarioExtractionTask,
  getScenarioE2eBatchTask,
  getScenarioExtractionTask,
  scenarioE2eBatchTaskView,
  scenarioExtractionTaskView,
} from './services/extractionScenarioTasks.js';
export type {
  ScenarioE2eBatchFailure,
  ScenarioE2eBatchProgress,
  ScenarioExtractionTaskProgress,
} from './services/extractionScenarioTasks.js';
export {
  caseBatchKey,
  selectCaseBatchCoverage,
} from './services/caseGenerationCheckpoint.js';
export type {
  CaseBatchCheckpointEntry,
  CaseBatchCoverage,
  CaseBatchMode,
} from './services/caseGenerationCheckpoint.js';
export {
  canManageExtractionTask,
  cancelExtractionTask,
  caseGenerationScopeOf,
  consumeExtractionTask,
  createCaseGenerationCheckpoint,
  createCaseGenerationTask,
  createExtractionTask,
  createImportStructureTask,
  createProtoDocTask,
  createProtoExtractionTask,
  extractionTaskView,
  getCaseGenerationTask,
  getLatestCaseGenerationTask,
  getLatestExtractionTask,
  getLatestImportStructureTask,
  getLatestProtoDocTask,
  resumeRunningCaseGenerationTasks,
} from './services/extractionTasks.js';
export type {
  CaseGenerationOrigin,
  CaseGenerationScope,
  ExtractionTaskKind,
  ExtractionTaskRow,
  ExtractionTaskStatus,
  ImportStructurePreview,
  ProtoTaskScopeGroup,
} from './services/extractionTasks.js';
export {
  findExtractionTaskById,
  markExtractionTaskConsumedCoalesce,
  touchExtractionTask,
} from './repositories/extractionTasks.js';
