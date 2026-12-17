/** Execution 窄契约：供全局证据改稿服务读取用例快照/执行记录/轮次快照，不拉入执行服务图。 */
export {
  findExecutionEvidenceCase,
  findExecutionRecord,
  listExecutionRecordHistory,
  listExecutionOutcomes,
  listRoundSnapshots,
} from './repositories/evidence.js';
export type {
  ExecutionEvidenceCaseRow,
  ExecutionOutcomeRow,
  ExecutionRecordRow,
  RoundSnapshotRow,
} from './repositories/evidence.js';
export {
  createRoundFromVersion,
  DEFAULT_EXIT_CRITERIA,
  evaluateRoundExitCriteria,
  insertRoundWithCases,
  migrateUnsplitInstanceResult,
  parseExitCriteriaValue,
  parseRoundPlanFields,
  ROUND_PHASE_LABELS,
  ROUND_PHASE_TYPES,
  roundScope,
  syncRunningRoundsWithVersionCases,
} from './services/rounds.js';
export { canManageRound, RoundWriteError, updateRound, type RoundActor } from './services/roundWrite.js';
export {
  hasRoundReminderNotification,
  listRunningRoundIdsByVersion,
  listRunningRoundSchedules,
} from './repositories/rounds.js';
export type { RoundExitEvaluation, RoundInsertInput, RoundPlanFields } from './services/rounds.js';
export {
  countAttachmentReferences,
  findCaseByIdAsync,
  findExecutionRecordInRound,
  findRoundWithProject,
  findVersionByIdAsync,
  insertCaseAiSuggestion,
  insertExecutionAttachment,
} from './repositories/access.js';
export type { CaseAiSuggestionInput } from './repositories/access.js';
