/** 执行实体 public API：结果标签、执行记录与轮次数据访问。 */
export { RESULT_MAP, executionModeTag } from './config/labels';
export { exportExecutionRecords, listExecutionRecords } from './api/records';
export { createExecutionRound, getExecutionRoundSummary, updateExecutionRound } from './api/rounds';
