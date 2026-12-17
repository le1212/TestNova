/**
 * 执行模块 public API：显式具名导出（禁止 export *）。
 */
export type { BackfillResult, ExecutionActor, ExecutionCaseMaintenanceCode, InstructionCaseContent, InstructionChange, InstructionContext, InstructionDraftResult, InstructionField, InstructionMaintainCode, InstructionRequirement, InstructionTriage, MaintainExecutionCaseInput, MaintainExecutionCaseResult, MaintainedChange, MaintainedField, MaintenanceLogSummary, MaintenanceStatus, NumericRange, RecordExecutionInput, UndoMaintenanceResult } from './services/index.js';
export {
  BACKFILL_RESULTS, BackfillDraftError, ExecutionCaseMaintenanceError, ExecutionRecordError, InstructionMaintainError, MAX_CASE_STEPS, MAX_CASE_TEXT_CHARS, MAX_CASE_TITLE_CHARS,
} from './services/index.js';
export {
  MAX_INSTRUCTION_CHARS, MAX_PROMPT_CHARS, MAX_REQUIREMENT_CHARS, MAX_STEPS, MAX_STEP_CHARS, MAX_TEXT_CHARS, MAX_TITLE_CHARS, applyBackfillDraft,
} from './services/index.js';
export {
  buildInstructionMaintainPrompt, canAccessRoundCase, collectInstructionContext, createBackfillDraft, createRound, currentExecution, deleteRecord, exportRecords,
} from './services/index.js';
export {
  findInstructionNumericRange, findInstructionRangeMisread, getCaseHistory, getDraft, getLatestCaseRecord, getMaintenanceStatus, getRoundDetail, getRoundSummary,
} from './services/index.js';
export {
  applyPendingBackfillDrafts, listBackfillDrafts, listRecords, maintainExecutionCase, mayExecuteCase, mayManageRound, mayReadRound, parseInstructionMaintainOutput, projectStats, rejectPendingBackfillDrafts,
} from './services/index.js';
export {
  recordExecution, rejectBackfillDraft, removeDraft, resolveExecutionEndpoint, resolveExecutionSource, saveDraft, submitRecord, undoExecutionCaseMaintenance, updateRoundPlan, versionStats,
} from './services/index.js';
export { attachmentFileReferenced, unlinkAttachmentFile } from './services/attachmentFiles.js';
export {
  countExecutionRecords,
  countVersionCases,
  listEndpointStatsByVersionId,
  listExecResultCountsByRoundId,
  listExecResultCountsByRoundIds,
  listProjectExecStats,
  listVersionRounds,
  summarizeExecutionRecords,
} from './repositories/query.js';
export type { RecordFilter } from './repositories/query.js';
export {
  findAnyRoundCaseExecution,
  findModuleName,
  findRoundCaseRow,
  insertExecRecord,
  upsertRoundCaseExecution,
} from './repositories/write.js';
export {
  deleteExecutionDraft,
  findRoundById,
  findRunningVersionRound,
  insertExecutionEvent,
  summarizeRound,
} from './repositories/core.js';
export type { RoundRow } from './repositories/core.js';
