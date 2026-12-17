/** Automation module public API: schedule/scenario services + shared environment reads; router is assembled by the composition root. */
export {
  assertValue,
  checkAssertions,
  decryptVariables,
  encryptVariables,
  evaluateApiAssertions,
  getPath,
  headerValue,
  interpolate,
  json,
  loadProjectVariables,
  resolveAutomationUrl,
} from './services/automationShared.js';
export type {
  ApiAssertionDetail,
  Assertion,
  AssertionResponse,
  JsonRecord,
} from './services/automationShared.js';
export {
  computeNextRun,
  describeSchedule,
  scanAutomationSchedules,
  startAutomationScheduleScheduler,
  upcomingRuns,
  validateScheduleInput,
} from './services/schedule.js';
export type { ScheduleConfig } from './services/schedule.js';
export {
  checksumOf,
  enqueueScenarioRun,
  formatScenarioStep,
  normalizePlaywrightScript,
  normalizeScenarioSource,
  recoverInterruptedScenarioRuns,
  validateApiSource,
} from './services/scenarioRunner.js';
export { settleRejectedScenarioRun } from './services/runInterrupt.js';
export {
  findEnvironmentByName,
  findLatestScenarioRevision,
  updateEnvironment,
  upsertEnvironment,
} from './repositories/scenarios.js';
export { insertScenarioRun } from './repositories/runs.js';
export {
  findLaunchEnvironment,
  insertScenarioRunItemFromScenario,
  listLaunchScenarios,
} from './repositories/launch.js';
export { advanceScheduleClock, findPendingScheduleRun, listDueSchedules } from './repositories/schedules.js';
