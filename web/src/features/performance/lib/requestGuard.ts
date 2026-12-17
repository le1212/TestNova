/**
 * 数据请求竞态守卫（纯判定，可单测）：
 * 性能页数据 hooks（scenarios/runs/detail）共用的响应落地与取消判定。
 *
 * 交错安全不变量：
 * - 每次发起请求先取得递增令牌（seq）；响应只在「令牌 == 当前令牌」时落地；
 * - 项目切换/关闭详情时令牌立即递增并清空数据——迟到的旧项目响应（无论多慢）都不会覆盖新项目数据；
 * - AbortSignal 是流量优化（取消无效请求），不是正确性的依据：即使取消失败
 *   （浏览器兼容/拦截器吞掉 abort），序号判定仍保证旧响应被丢弃。
 */
/** 取消异常（axios CanceledError）不是业务失败：静默丢弃，不进 error 态。 */
export function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'ERR_CANCELED');
}

/** 响应落地判定：令牌仍匹配（未被更新请求/项目切换作废）才允许写状态。 */
export function shouldApplyResponse(responseSeq: number, currentSeq: number): boolean {
  return responseSeq === currentSeq;
}
