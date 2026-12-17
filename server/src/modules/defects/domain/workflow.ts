import {
  DEFECT_STATUS_FLOW,
  FAST_CLOSE_RESOLUTION_TYPES,
  FAST_CLOSE_STATUSES,
  OPEN_DEFECT_STATUSES,
  RESOLUTION_TYPES,
} from '../../../defectStatuses.js';

export {
  DEFECT_STATUS_FLOW,
  FAST_CLOSE_RESOLUTION_TYPES,
  FAST_CLOSE_STATUSES,
  OPEN_DEFECT_STATUSES,
  RESOLUTION_TYPES,
} from '../../../defectStatuses.js';

export interface TransitionInput {
  currentStatus: string;
  nextStatus: string;
  actorId?: number;
  resolverId?: number | null;
  verifierId?: number | null;
  /** 缺陷报告人：验证人缺省时的兜底人选（测试提缺陷 → 开发修复 → 报告人验证的主路径零指派） */
  reporterId?: number | null;
  resolutionType?: string | null;
  duplicateOfDefectId?: number | null;
  fixedVersionId?: number | null;
  targetFixDate?: string | null;
  hasProjectVersions: boolean;
  note?: string | null;
  verificationNote?: string | null;
}

/**
 * 解析验证人：显式指定优先；未指定时回落报告人（测试提缺陷 → 开发修复 → 报告人验证的主路径零指派）。
 * 报告人不可用（空/就是解决者本人）时返回 null，由上层校验给出可读错误。
 */
export function resolveVerifierId(verifierId: number | null | undefined, reporterId: number | null | undefined, resolverId: number | null | undefined): number | null {
  if (verifierId) return verifierId;
  if (reporterId && Number(reporterId) !== Number(resolverId)) return reporterId;
  return null;
}

export function validateDefectTransition(input: TransitionInput): string | null {
  const { currentStatus, nextStatus } = input;
  if (currentStatus === nextStatus) return null;
  if (!(DEFECT_STATUS_FLOW[currentStatus] || []).includes(nextStatus)) return `不允许从“${currentStatus}”流转到“${nextStatus}”`;
  if (nextStatus === 'pending_confirmation' && !input.note?.trim()) return '提交确认必须填写说明';
  if (nextStatus === 'acknowledged' && !input.note?.trim()) return '确认缺陷必须填写确认结论';
  if (nextStatus === 'in_progress' && !input.note?.trim()) return '开始处理必须填写处理说明';
  if (nextStatus === 'deferred') {
    if (!input.note?.trim()) return '申请延期必须填写延期原因';
    if (!input.targetFixDate) return '申请延期必须填写计划修复日期';
  }
  if (nextStatus === 'reopened' && !input.note?.trim()) return '重新打开必须填写原因';
  if (nextStatus === 'resolved') {
    if (!input.resolutionType || !RESOLUTION_TYPES.includes(input.resolutionType as typeof RESOLUTION_TYPES[number])) return '进入已解决必须选择解决结果';
    // 验证人缺省时由 resolveVerifierId 回落报告人；两者都不可用（如报告人就是解决者）才要求显式指定
    if (!input.verifierId) return '进入已解决前必须指定验证人（验证人不能是解决者本人，可指定报告人或他人）';
    if (input.resolutionType === 'duplicate' && !input.duplicateOfDefectId) return '标记为重复缺陷时必须关联主缺陷';
    if (input.resolutionType === 'fixed' && input.hasProjectVersions && !input.fixedVersionId) return '项目存在版本时，已修复缺陷必须填写修复版本';
    if (input.verifierId === input.actorId) return '解决者不能指定自己为验证人';
  }
  if (nextStatus === 'pending_verification' && currentStatus !== 'resolved') return '只有已解决缺陷可以进入待验证';
  if (nextStatus === 'closed') {
    if (FAST_CLOSE_STATUSES.includes(currentStatus)) {
      if (!input.resolutionType || !FAST_CLOSE_RESOLUTION_TYPES.includes(input.resolutionType)) return '这个阶段只能以无效缺陷、重复缺陷或设计如此的方式直接关闭';
      if (!input.note?.trim()) return '直接关闭必须填写判定依据';
      if (input.resolutionType === 'duplicate' && !input.duplicateOfDefectId) return '标记为重复缺陷时必须关联主缺陷';
    } else {
      // 关闭权：指定验证人，或（验证人缺位的遗留/导入缺陷）报告人兜底——报告人是质量问题第一责任人
      const verifier = resolveVerifierId(input.verifierId, input.reporterId, input.resolverId);
      if (!verifier) return '关闭缺陷前必须指定验证人';
      if (input.actorId !== verifier) return '只有指定验证人可以关闭缺陷';
      if (input.resolverId && input.actorId === input.resolverId) return '解决者不能验证关闭自己解决的缺陷';
      if (!input.verificationNote?.trim()) return '关闭缺陷时必须填写验证结论';
    }
  }
  return null;
}

export function validateNodeInput(status: string, input: Record<string, unknown> = {}, fromStatus = ''): string | null {
  const has = (...keys: string[]) => keys.some((key) => String(input[key] ?? '').trim());
  if (status === 'pending_confirmation' && !has('transition_note', 'confirmation')) return '确认节点必须填写确认说明';
  if (status === 'acknowledged' && !has('transition_note', 'confirmation')) return '确认节点必须填写确认结论';
  if (status === 'in_progress' && !has('transition_note', 'processing_note')) return '处理节点必须填写处理说明';
  if (status === 'deferred' && !has('transition_note', 'defer_reason')) return '延期节点必须填写延期原因';
  if (status === 'resolved' && !has('transition_note', 'fix_note', 'resolution')) return '解决节点必须填写修复说明';
  if (status === 'pending_verification' && !has('transition_note', 'verification_result')) return '待验证节点必须提交验证信息';
  if (status === 'closed') {
    if (FAST_CLOSE_STATUSES.includes(fromStatus)) {
      if (!has('transition_note', 'invalid_reason')) return '直接关闭必须填写判定依据';
    } else if (!has('verification_note', 'verification_result')) return '关闭节点必须填写验证结论';
  }
  if (status === 'reopened' && !has('transition_note', 'reopen_reason')) return '重新打开必须填写原因';
  return null;
}

export function dueState(targetFixDate?: string | null, today = new Date()): 'none' | 'overdue' | 'due_soon' | 'on_track' {
  if (!targetFixDate) return 'none';
  const target = new Date(`${targetFixDate}T00:00:00`);
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((target.getTime() - base.getTime()) / 86_400_000);
  if (days < 0) return 'overdue';
  if (days <= 3) return 'due_soon';
  return 'on_track';
}

export function isOpenDefect(status: string): boolean {
  return OPEN_DEFECT_STATUSES.includes(status);
}

export function priorityRank(priority: string): number {
  return ({ P0: 0, P1: 1, P2: 2, P3: 3 } as Record<string, number>)[priority] ?? 4;
}
