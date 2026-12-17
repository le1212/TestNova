/** AI 评审共享逻辑共享逻辑：GET 取最近结果与过期标记，POST 触发后回读并统一收尾提示，保持单一数据源。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntApp } from 'antd';
import { getDecisionCheck, runDecisionCheck } from '../api/decisionCheck';
import { errorText } from '../../../shared/lib/errorText';

export interface DecisionFinding {
  code: string;
  level: 'pass' | 'suggestion' | 'needs-review';
  message: string;
  /** 该结论的判定概率（服务端已按结论方向换算） */
  probability?: number | null;
  confidence?: number | null;
  suggested?: string | null;
  /** 因把握不足被降级为「需人工判断」 */
  downgraded?: boolean;
  /** 降级原因：模型未给出把握 / 把握低于阈值 */
  downgrade_reason?: 'missing' | 'below' | null;
  /** 降级前的等级：用于说明「原本判定为什么」 */
  original_level?: 'pass' | 'suggestion' | null;
  /** 触发降级的阈值（触发时的值，不随设置变更改写） */
  min_confidence?: number | null;
}

export interface DecisionCheckData {
  run: {
    findings: DecisionFinding[];
    model: string;
    created_at: string;
    creator_name?: string | null;
    /** 结论按哪一版解释规则产生：与当前版本不一致时不得当成本版事实展示 */
    scenario_version?: string;
  } | null;
  stale: boolean;
  /** 过期原因：内容变更 / 判定规则升级，两者的提示文案不同 */
  stale_reason?: 'content' | 'rules' | null;
  available: boolean;
}

/** 结果三级：通过 / 建议 / 需人工判断（低置信度一律降级，不冒充结论） */
export const DECISION_LEVEL_META: Record<DecisionFinding['level'], { label: string; color: string }> = {
  pass: { label: '通过', color: 'green' },
  suggestion: { label: '建议', color: 'orange' },
  'needs-review': { label: '需人工判断', color: 'red' },
};

/** 把握不足的「通过」：结论方向没变，只是不能当定论——用红色「需人工判断」会与正文的通过陈述自相矛盾 */
export const DECISION_SUSPECT_META = { label: '通过（存疑）', color: 'gold' };

/** 展示用徽标：仅「原判定为通过、因把握不足降级」的行改挂存疑徽标，其余按最终等级显示。 */
export function decisionBadge(finding: DecisionFinding): { label: string; color: string } {
  if (finding.level === 'needs-review' && finding.original_level === 'pass') return DECISION_SUSPECT_META;
  return DECISION_LEVEL_META[finding.level] || DECISION_LEVEL_META.suggestion;
}

export function decisionPercent(value?: number | null): string | null {
  return typeof value === 'number' ? `${Math.round(value * 100)}%` : null;
}

/** endpoint 变化即重新加载（如抽屉切换需求点）；fallbackError 为请求失败且响应体无 error 时的兜底文案（各场景自述） */
export function useDecisionCheck(endpoint: string | null, fallbackError: string) {
  const { message } = AntApp.useApp();
  const [data, setData] = useState<DecisionCheckData | null>(null);
  const [loading, setLoading] = useState(Boolean(endpoint));
  const [running, setRunning] = useState(false);

  // 只采纳最新一次请求的响应：endpoint 变化（如抽屉切换需求点）或组件卸载后，
  // 在途旧响应不得覆盖新 endpoint 的数据，也不得误报加载失败
  const requestSeq = useRef(0);

  const load = useCallback((quiet: boolean) => {
    if (!endpoint) return Promise.resolve();
    const seq = ++requestSeq.current;
    if (!quiet) setLoading(true);
    return getDecisionCheck<DecisionCheckData>(endpoint)
      .then(({ data }) => { if (seq === requestSeq.current) setData(data); })
      .catch(() => { if (seq === requestSeq.current) message.error('检查记录加载失败'); })
      .finally(() => { if (seq === requestSeq.current) setLoading(false); });
  }, [endpoint, message]);

  useEffect(() => {
    if (endpoint) load(false);
    // 清理时前移序号使在途响应失效，配合上方守卫还原「切换即加载、旧响应作废」语义
    return () => { requestSeq.current += 1; };
  }, [endpoint, load]);

  // 成功/失败反馈在共享 hook 收口，各检查面板不再各写一份相同的提示逻辑
  const run = async (): Promise<void> => {
    if (!endpoint) return;
    setRunning(true);
    try {
      const { data: result } = await runDecisionCheck<DecisionFinding>(endpoint);
      // POST 只返回本次结果，可用性与历史由 GET 口径提供，重新拉取保持单一数据源
      await load(true);
      // 按等级分别计数：降级后的结论是「需人工判断」，与「建议」混算会让提示与实际行数对不上
      const findings = result.findings || [];
      const suggestions = findings.filter((finding) => finding.level === 'suggestion').length;
      const review = findings.filter((finding) => finding.level === 'needs-review').length;
      const parts = [suggestions ? `${suggestions} 项建议` : null, review ? `${review} 项待人工确认` : null].filter(Boolean);
      message.success(parts.length ? `检查完成，${parts.join('、')}` : '检查完成，未发现需要改进的问题');
    } catch (error: any) {
      message.error(errorText(error, fallbackError));
    } finally {
      setRunning(false);
    }
  };

  /** 静默重取最近结果（应用改进稿等操作后同步过期状态） */
  const refresh = useCallback(() => load(true), [load]);

  return { data, loading, running, run, refresh };
}
