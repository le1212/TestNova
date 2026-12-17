/** 缺陷状态/解决/严重度/类型标签唯一事实源（前端）。后端同步点：server/src/modules/defects/domain/labels.ts。 */

export const STATUS_LABEL: Record<string, string> = {
  new: '新建',
  pending_confirmation: '待确认',
  acknowledged: '已确认',
  in_progress: '处理中',
  deferred: '延期处理',
  resolved: '已解决',
  pending_verification: '待验证',
  closed: '已关闭',
  reopened: '重新打开',
};

export const STATUS_ACTION_LABEL: Record<string, string> = {
  pending_confirmation: '提交确认',
  acknowledged: '确认并指派',
  in_progress: '开始处理',
  deferred: '申请延期',
  resolved: '提交修复',
  pending_verification: '提交验证',
  closed: '验证并关闭',
  reopened: '重新打开',
};

/** 状态色板：列表、看板、详情共用，禁止页面再定义副本。 */
export const STATUS_COLOR: Record<string, string> = {
  new: 'blue',
  pending_confirmation: 'geekblue',
  acknowledged: 'cyan',
  in_progress: 'gold',
  deferred: 'purple',
  resolved: 'green',
  pending_verification: 'orange',
  closed: 'default',
  reopened: 'volcano',
};

/** 判定无效/重复可跳过验证闭环直接关闭的阶段。 */
export const FAST_CLOSE_STATUSES = ['new', 'pending_confirmation', 'acknowledged'];

/** 快速关闭允许的结论：没有修复产物需要验证的判定类结论；无法重现/外部原因仍走验证链。 */
export const FAST_CLOSE_RESOLUTION_TYPES = ['invalid', 'duplicate', 'as_designed'];

/** 开放状态全集（未关闭口径）。后端同步点：server/src/defectStatuses.ts。 */
export const OPEN_DEFECT_STATUSES = [
  'new',
  'pending_confirmation',
  'acknowledged',
  'in_progress',
  'deferred',
  'resolved',
  'pending_verification',
  'reopened',
];

/** 待处理口径：需要负责人动手的开放状态；待确认、待验证是独立流转节点，不计入。 */
export const HANDLING_STATUSES = ['new', 'acknowledged', 'in_progress', 'deferred', 'reopened'];

export const RESOLUTION_LABEL: Record<string, string> = {
  fixed: '已修复',
  duplicate: '重复缺陷',
  invalid: '无效缺陷',
  external_cause: '外部原因',
  cannot_reproduce: '无法重现',
  as_designed: '设计如此',
  postponed: '延期处理',
  wont_fix: '不予解决',
};

export const SEVERITY_LABEL: Record<string, string> = {
  critical: '致命',
  high: '严重',
  medium: '一般',
  low: '轻微',
};

/** 历史导入的严重度别名（禅道 S1-S4 / 1-4）→ 系统四档；只做展示归一，不改写数据。
 *  映射方向与 server/src/modules/defects/services/zentao.ts 的 SEVERITY_MAP 保持一致。 */
const SEVERITY_ALIASES: Record<string, string> = {
  S1: 'critical', S2: 'high', S3: 'medium', S4: 'low',
  '1': 'critical', '2': 'high', '3': 'medium', '4': 'low',
};

export function normalizeSeverity(value: unknown): string {
  const key = String(value ?? '');
  return SEVERITY_ALIASES[key] || key;
}

/** 严重度展示名：兼容历史别名，未知值原样返回（不静默吞成空）。 */
export function severityLabel(value: unknown): string {
  const key = normalizeSeverity(value);
  return SEVERITY_LABEL[key] || String(value ?? '');
}

export const TYPE_LABEL: Record<string, string> = {
  functional: '功能',
  ui: '界面',
  performance: '性能',
  security: '安全',
  compatibility: '兼容性',
  data: '数据',
  other: '其他',
};

/** 缺陷来源展示：执行转缺陷 / AI 生成 / 手工创建。 */
export const SOURCE_LABEL: Record<string, string> = {
  execution: '执行',
  ai: 'AI',
  manual: '手工',
};
