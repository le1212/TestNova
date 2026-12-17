/** 工具审批展示：风险等级、字段行与状态文案。 */
import type { ChatMsg, ToolApproval } from './chatUtils';

export const APPROVAL_RISK_LABELS: Record<string, string> = {
  "destructive": "删除/合并类操作",
  "write": "数据写入",
  "external": "外部服务调用",
  "read": "查询"
};

const LOCAL_OPERATION_TOOLS = new Set(['run_command', 'run_script', 'write_file']);

const APPROVAL_FIELD_LABELS: Record<string, string> = {
  "case_ids": "用例 ID",
  "case_id": "用例 ID",
  "ids": "ID 列表",
  "round_id": "轮次 ID",
  "version_id": "版本 ID",
  "defect_ids": "缺陷 ID",
  "defect_id": "缺陷 ID",
  "module_id": "模块 ID",
  "module_ids": "模块 ID",
  "requirement_id": "需求文档 ID",
  "requirement_point_id": "需求点 ID",
  "project_id": "项目 ID",
  "user_ids": "用户 ID",
  "user_id": "用户 ID",
  "task_id": "任务 ID",
  "title": "标题",
  "name": "名称",
  "status": "状态",
  "reason": "原因",
  "content": "内容",
  "steps": "步骤",
  "expected": "预期结果",
  "precondition": "前置条件",
  "priority": "优先级",
  "tags": "标签",
  "endpoints": "适用端",
  "module": "模块",
  "on_confirmed": "已确认需求点"
};

export function approvalInputLines(input: unknown): { label: string; value: string }[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [];
  return Object.entries(input).map(([key, value]) => ({
    label: APPROVAL_FIELD_LABELS[key] || key,
    value: typeof value === 'string' ? value : JSON.stringify(value),
  }));
}

export function approvalRiskLabel(risk: string, toolName?: string): string {
  if (toolName && LOCAL_OPERATION_TOOLS.has(toolName)) return '本地命令/文件操作';
  return APPROVAL_RISK_LABELS[risk] || '高风险操作';
}

export function approvalReasonText(reason?: string): string {
  switch (reason) {
    case 'approval_timeout': return '等待确认超时';
    case 'request_aborted': return '对话已取消';
    case 'user_denied': return '你已拒绝';
    default: return reason || '';
  }
}

export function approvalStatusText(approval: ToolApproval): string {
  switch (approval.status) {
    case 'submitting': return '正在提交…';
    case 'approved': return '已允许执行';
    case 'denied': return '已拒绝，操作未执行';
    case 'expired': return '已超时，操作未执行';
    case 'cancelled': return '对话已结束，操作未执行';
    default: return '等待你的确认';
  }
}

/** 回合结束（完成/中止/断流）时，未处理的审批统一标记为已取消，避免卡片永远停在等待状态。 */
export function closePendingApprovals(messages: ChatMsg[]): ChatMsg[] {
  return messages.map((message) => {
    if (!message.approvals?.some((approval) => approval.status === 'pending' || approval.status === 'submitting')) return message;
    return {
      ...message,
      approvals: message.approvals.map((approval) => (
        approval.status === 'pending' || approval.status === 'submitting'
          ? { ...approval, status: 'cancelled', reason: '对话已结束' }
          : approval
      )),
    };
  });
}
