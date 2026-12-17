/** GitLab 变更回归展示标签：原因/候选状态/分层/规则/同步/文件变更。 */
export const REASON_META: Record<string, { label: string; color: string }> = {
  ai_impact: { label: 'AI 影响分析', color: 'blue' },
  requirement_chain: { label: '需求点追溯', color: 'green' },
  case_tag: { label: '标签规则', color: 'purple' },
  core_baseline: { label: '核心回归', color: 'gold' },
  manual: { label: '人工加入', color: 'default' },
};

export const CANDIDATE_STATUS: Record<string, { label: string; color: string }> = {
  pending: { label: '待评审', color: 'gold' },
  accepted: { label: '已接受', color: 'green' },
  rejected: { label: '已拒绝', color: 'default' },
};

export const TIER_META: Record<string, { label: string; color: string }> = {
  must: { label: '必测', color: 'green' },
  optional: { label: '建议', color: 'default' },
};

export const RULE_TYPE_META: Record<string, { label: string; color: string }> = {
  case_tag: { label: '标签', color: 'purple' },
};

export const SYNC_STATUS: Record<string, { label: string; color: string }> = {
  idle: { label: '未同步', color: 'default' },
  running: { label: '同步中', color: 'processing' },
  success: { label: '成功', color: 'success' },
  partial: { label: '部分成功', color: 'warning' },
  failed: { label: '失败', color: 'error' },
};

export const PRIORITY_COLOR: Record<string, string> = { P0: 'red', P1: 'orange', P2: 'blue', P3: 'default' };

export const FILE_CHANGE_META: Record<string, { label: string; color: string }> = {
  added: { label: '新增', color: 'green' },
  modified: { label: '修改', color: 'blue' },
  deleted: { label: '删除', color: 'red' },
  renamed: { label: '重命名', color: 'purple' },
};
