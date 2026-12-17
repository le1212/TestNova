/** 飞书消息状态与调试结果色条映射。 */
export const MESSAGE_STATUS: Record<string, { label: string; color: string }> = {
  ok: { label: '已回答', color: 'green' },
  no_hit: { label: '无命中', color: 'default' },
  command: { label: '命令', color: 'blue' },
  rejected: { label: '已拒绝', color: 'orange' },
  rate_limited: { label: '限流', color: 'gold' },
  error: { label: '异常', color: 'red' },
};

/** 调试结果卡左侧色条的语义色（未收录状态一律按警告色兜底）。 */
export const SIM_TONE: Record<string, string> = {
  ok: 'is-ok',
  no_hit: 'is-warn',
  command: 'is-info',
  rejected: 'is-warn',
  rate_limited: 'is-warn',
  error: 'is-error',
};
