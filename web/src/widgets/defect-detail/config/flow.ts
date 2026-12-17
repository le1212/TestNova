/** 缺陷状态流转图：主流程顺序与「当前可走」规则组（详情页与流转弹窗共用）。 */

export const MAIN_FLOW = ['new', 'pending_confirmation', 'acknowledged', 'in_progress', 'resolved', 'pending_verification', 'closed'];

/** 状态流转规则：from 为可选起始状态（并列），steps 为后续路径；status 命中 STATUS_COLOR/STATUS_LABEL，back 表示回退边；
 *  note 为节点微提示，hint 为整条规则的填写说明行；from 命中 defect.status 时该行高亮为「当前可走」。 */
export const FLOW_RULE_GROUPS: Array<{
  title: string;
  rules: Array<{
    from: string[];
    steps: Array<{ label: string; status?: string; note?: string; back?: boolean }>;
    hint?: string;
  }>;
}> = [
  {
    title: '主流程',
    rules: [
      {
        from: ['new'],
        steps: [
          { label: '已确认', status: 'acknowledged', note: '指派负责人' },
          { label: '处理中', status: 'in_progress' },
          { label: '已解决', status: 'resolved' },
          { label: '待验证', status: 'pending_verification' },
          { label: '已关闭', status: 'closed' },
        ],
      },
    ],
  },
  {
    title: '快速关闭与特殊解决',
    rules: [
      {
        from: ['new', 'pending_confirmation', 'acknowledged'],
        steps: [{ label: '直接关闭' }],
        hint: '判定无效缺陷 / 重复缺陷 / 设计如此 · 需填写判定依据',
      },
      {
        from: ['pending_confirmation'],
        steps: [
          { label: '已解决', status: 'resolved' },
          { label: '待验证', status: 'pending_verification' },
          { label: '已关闭', status: 'closed' },
        ],
        hint: '解决类型：外部原因 / 无法重现 / 延期处理 / 不予解决',
      },
    ],
  },
  {
    title: '延期与重开',
    rules: [
      {
        from: ['acknowledged', 'in_progress', 'deferred'],
        steps: [
          { label: '延期处理', status: 'deferred' },
          { label: '处理中', status: 'in_progress' },
        ],
        hint: '需填写延期原因与计划修复日期',
      },
      {
        from: ['pending_verification'],
        steps: [
          { label: '重新打开', back: true },
          { label: '处理中', status: 'in_progress' },
          { label: '已解决', status: 'resolved' },
          { label: '待验证', status: 'pending_verification' },
        ],
      },
      {
        from: ['closed'],
        steps: [
          { label: '重新打开', back: true },
          { label: '处理中', status: 'in_progress' },
        ],
      },
    ],
  },
];
