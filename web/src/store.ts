/** 兼容入口：会话状态与领域标签已按 FSD 归位；保留显式转发，存量调用点不动。 */
export { useStore } from './entities/session';
export type { Project, Org } from './entities/session';
export { CASE_STATUS_MAP } from './entities/case';
export { RESULT_MAP } from './entities/execution';
export { PRIORITY_MAP } from './shared/config/priority';
