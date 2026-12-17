/** 执行结果标签唯一事实源（原 store.ts 内联映射）。 */

export const RESULT_MAP: Record<string, { label: string; color: string }> = {
  passed: { label: '通过', color: '#2e8b57' },
  failed: { label: '失败', color: '#c0392b' },
  blocked: { label: '阻塞', color: '#d98e32' },
  skipped: { label: '跳过', color: '#8a8f98' },
  unexecuted: { label: '未执行', color: '#b9bec7' },
};

/**
 * 执行来源标签唯一事实源（exec_records.execution_mode）。
 * MCP 实测直写自 2026-12-08 起写 'mcp'，此前一直冒充「手工执行」。
 */
const EXECUTION_MODE_MAP: Record<string, { label: string; color: string }> = {
  automation: { label: '自动化执行', color: 'blue' },
  mcp: { label: 'MCP 执行', color: 'purple' },
  agent: { label: 'AI 执行', color: 'cyan' },
  manual: { label: '手工执行', color: 'default' },
};

/** 未知来源按手工执行兜底，保持既有展示口径不变。 */
export function executionModeTag(mode: string | null | undefined): { label: string; color: string } {
  return EXECUTION_MODE_MAP[String(mode || 'manual')] || EXECUTION_MODE_MAP.manual;
}
