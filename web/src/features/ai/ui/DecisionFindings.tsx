/** AI 评审 findings 通用展示：行卡布局 + 三级徽标 + 概率/置信度；rowAction 供场景在行尾追加操作位。 */
import type { ReactNode } from 'react';
import { Alert, Tag } from 'antd';
import { DECISION_LEVEL_META, decisionBadge, decisionPercent, type DecisionFinding } from '../model/decisionCheck';

/** 过期提示按原因区分：规则升级时内容并未变化，套用「内容已有更新」是失真的反馈 */
const STALE_MESSAGE: Record<'content' | 'rules', string> = {
  content: '内容在本次检查后已有更新，以下结论可能过期，建议重新检查',
  rules: '判定规则已升级，以下为旧版规则产生的结论，建议重新检查',
};

export default function DecisionFindings({
  findings,
  staleReason,
  rowAction,
}: {
  findings: DecisionFinding[];
  /** 过期原因：content=内容变更 / rules=判定规则升级 */
  staleReason?: 'content' | 'rules' | null;
  /** 每行行尾的按需操作位（如用例改进的逐条入口）；返回 null 的行不渲染 */
  rowAction?: (finding: DecisionFinding) => ReactNode;
}) {
  // 旧版规则产出的概率方向是错的，不能再当成本版事实渲染数值
  const legacyNumbers = staleReason === 'rules';
  return (
    <>
      {staleReason && (
        <Alert className="decision-alert" type="warning" showIcon message={STALE_MESSAGE[staleReason]} />
      )}
      <div className="decision-findings">
        {findings.map((finding) => {
          const badge = decisionBadge(finding);
          const probability = legacyNumbers ? null : decisionPercent(finding.probability);
          const confidence = legacyNumbers ? null : decisionPercent(finding.confidence);
          const threshold = decisionPercent(finding.min_confidence);
          const original = finding.original_level ? DECISION_LEVEL_META[finding.original_level].label : null;
          // 降级行必须说明依据，且「原本通过的结论」与「原本就是建议」要说不同的话：
          // 前者方向没变（只是不能当定论），后者才是真的需要人工判断
          const downgrade = finding.downgraded
            ? finding.original_level === 'pass'
              ? finding.downgrade_reason === 'missing'
                ? '模型未给出把握，请人工确认'
                : `把握低于阈值${threshold ? ` ${threshold}` : ''}，请人工确认`
              : finding.downgrade_reason === 'missing'
                ? `模型未给出把握${original ? `，原判定「${original}」` : ''}，请人工判断`
                : `低置信度：低于阈值${threshold ? ` ${threshold}` : ''}${original ? `，原判定「${original}」` : ''}`
            : null;
          const action = rowAction?.(finding);
          const metaParts = [
            probability ? `判定概率 ${probability}` : null,
            confidence ? `置信度 ${confidence}` : null,
            legacyNumbers ? '旧版规则结果' : null,
            downgrade,
          ].filter(Boolean);
          return (
            <div className="decision-finding" key={finding.code}>
              <Tag color={badge.color}>{badge.label}</Tag>
              <div className="decision-finding-body">
                <div>{finding.message}</div>
                {metaParts.length > 0 && <div className="decision-finding-meta">{metaParts.join(' · ')}</div>}
              </div>
              {action && <div className="decision-finding-action">{action}</div>}
            </div>
          );
        })}
      </div>
    </>
  );
}
