/** 执行用例维护切片 public API：单条维护弹窗、疑似缺陷弹窗与维护草稿类型。 */
export { CaseMaintainModal } from './ui/CaseMaintainModal';
export { CaseDefectModal } from './ui/CaseDefectModal';
export type {
  AiChange,
  AiField,
  AiResult,
  AiTriage,
  CaseRow,
  CreatedDefect,
  MaintainDraftPayload,
  MaintainedPayload,
  MaintenanceStatus,
  UndonePayload,
} from './api/maintainClient';
