/** 缺陷状态机共享常量：状态流转、快速关闭、结论集合与开放状态。缺陷模块与轮次/协作等消费者共用。 */
export const DEFECT_STATUS_FLOW: Record<string, string[]> = {
  new: ['acknowledged', 'closed'],
  pending_confirmation: ['acknowledged', 'resolved', 'closed'],
  acknowledged: ['in_progress', 'deferred', 'resolved', 'closed'],
  in_progress: ['resolved', 'deferred'],
  deferred: ['in_progress', 'resolved'],
  resolved: ['pending_verification'],
  pending_verification: ['closed', 'reopened'],
  closed: ['reopened'],
  reopened: ['in_progress'],
};

/** 判定无效/重复/设计如此可以跳过验证闭环直接关闭的阶段。 */
export const FAST_CLOSE_STATUSES = ['new', 'pending_confirmation', 'acknowledged'];

/** 快速关闭允许的结论：都是"没有修复产物需要验证"的判定类结论；无法重现/外部原因仍走验证链。 */
export const FAST_CLOSE_RESOLUTION_TYPES = ['invalid', 'duplicate', 'as_designed'];

/** Resolution values describe why a defect was resolved; they are not statuses. */
export const RESOLUTION_TYPES = [
  'fixed', 'duplicate', 'invalid', 'external_cause', 'cannot_reproduce', 'as_designed', 'postponed', 'wont_fix',
] as const;

/** 所有"未终结"状态：统计口径、发布门禁、逾期判断共用这一份。同步点：web/src/entities/defect/config/labels.ts。 */
export const OPEN_DEFECT_STATUSES = ['new', 'pending_confirmation', 'acknowledged', 'in_progress', 'deferred', 'resolved', 'pending_verification', 'reopened'];
