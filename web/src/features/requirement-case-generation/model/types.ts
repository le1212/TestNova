/** 批量生成抽屉的入参与结果类型。 */
export interface BatchCaseGenerationDrawerProps {
  open: boolean;
  projectId: number | null;
  /** 需求点勾选范围；通知深链恢复时可为空（以任务自带范围为准） */
  pointIds: number[];
  pointTitleById: Map<number, string>;
  /** 通知深链携带的任务 id */
  taskId?: number | null;
  onTaskHandled?: () => void;
  onClose: () => void;
  onImported: () => void;
}

export interface SettledOutcome {
  inserted: number;
  linked: number;
  reused?: number;
}
