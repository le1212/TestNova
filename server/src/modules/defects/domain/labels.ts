/** 缺陷状态的中文展示名：服务端多处共用，避免状态文案散落在路由与 AI 能力里各自维护。同步点：web/src/features/defects/types.ts。 */
const STATUS_LABELS: Record<string, string> = {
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

export function statusLabel(status: unknown): string {
  const key = String(status || '');
  return STATUS_LABELS[key] || key;
}

/** 缺陷严重程度的中文展示名：报告、缺陷总结等展示层共用。 */
const SEVERITY_LABELS: Record<string, string> = {
  critical: '致命',
  high: '严重',
  medium: '一般',
  low: '轻微',
};

export function severityLabel(severity: unknown): string {
  const key = String(severity || '');
  return SEVERITY_LABELS[key] || key;
}
