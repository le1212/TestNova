/** 导入质量体检抽屉：展示第 0 层 lint 结论（证据 + 建议），点击定位到具体需求点。 */
import { Button, Drawer, Empty, Tag } from 'antd';
import { AimOutlined, CheckCircleFilled, RobotOutlined } from '@ant-design/icons';
import type { AuditReport, QualityIssue, QualityIssueType, QualitySeverity } from '../../../entities/requirement';

export const QUALITY_TYPE_LABEL: Record<QualityIssueType, string> = {
  pseudo_point: '章节伪需求点',
  dangling_reference: '内容缺失/外部引用',
  too_short: '描述过短',
  multi_rule: '一点多义，建议拆分',
  category_missing: '未分类',
  duplicate_title: '疑似重复',
  priority_default: '优先级未校准',
};

const SEVERITY_LABEL: Record<QualitySeverity, string> = { high: '高', medium: '中', low: '低' };

const SEVERITY_ORDER: QualitySeverity[] = ['high', 'medium', 'low'];

interface RequirementQualityDrawerProps {
  open: boolean;
  docName: string;
  report: AuditReport | null;
  loading: boolean;
  checkedAt?: string;
  onClose: () => void;
  onLocate: (issue: QualityIssue) => void;
  /** 打开第 2 层 AI 纠偏计划抽屉 */
  onOpenFixPlan: () => void;
}

export default function RequirementQualityDrawer({
  open,
  docName,
  report,
  loading,
  checkedAt,
  onClose,
  onLocate,
  onOpenFixPlan,
}: RequirementQualityDrawerProps) {
  const groups = report
    ? SEVERITY_ORDER
      .map((severity) => ({ severity, items: report.issues.filter((issue) => issue.severity === severity) }))
      .filter((group) => group.items.length)
    : [];

  return (
    <Drawer
      className="requirements-quality-drawer"
      title={(
        <span className="quality-title">
          导入质量体检<span className="quality-title-doc">{docName}</span>
        </span>
      )}
      open={open}
      onClose={onClose}
      width="min(640px, calc(100vw - 32px))"
    >
      {loading && <div className="quality-loading">正在体检…</div>}
      {!loading && report && (
        <>
          <div className="quality-summary">
            <div className={`quality-score${report.score >= 80 ? ' is-good' : report.score >= 50 ? ' is-mid' : ' is-bad'}`}>
              <b>{report.score}</b><span>/100</span>
            </div>
            <div className="quality-summary-copy">
              <b>{report.issue_count} 个问题</b>
              <span>
                覆盖 {report.flagged_points}/{report.total} 个需求点 ·
                高 {report.by_severity.high} / 中 {report.by_severity.medium} / 低 {report.by_severity.low}
                {checkedAt && ` · ${checkedAt.slice(0, 16)}`}
              </span>
              <span className="quality-summary-note">规则体检只做识别与建议，不会改动数据；处理后重新打开即刷新。</span>
            </div>
            <Button size="small" type="primary" ghost icon={<RobotOutlined />} className="quality-fix-entry" onClick={onOpenFixPlan}>
              AI 纠偏
            </Button>
          </div>

          {groups.length ? groups.map((group) => (
            <section className="quality-group" key={group.severity}>
              <div className={`quality-group-head is-${group.severity}`}>
                <span>{SEVERITY_LABEL[group.severity]}优先</span>
                <i>{group.items.length}</i>
              </div>
              {group.items.map((issue, index) => (
                <div className="quality-issue" key={`${issue.type}-${issue.point_id ?? 'doc'}-${index}`}>
                  <div className="quality-issue-head">
                    <Tag className="quality-issue-type">{QUALITY_TYPE_LABEL[issue.type]}</Tag>
                    <span className="quality-issue-title" title={issue.point_title}>
                      {issue.point_id ? issue.point_title : '整份文档'}
                    </span>
                    {issue.point_id && (
                      <button type="button" className="quality-locate" onClick={() => onLocate(issue)}>
                        <AimOutlined />定位
                      </button>
                    )}
                  </div>
                  <p className="quality-issue-message">{issue.message}</p>
                  {issue.evidence && <blockquote className="quality-issue-evidence">{issue.evidence}</blockquote>}
                  <p className="quality-issue-suggestion">建议：{issue.suggestion}</p>
                </div>
              ))}
            </section>
          )) : (
            <div className="quality-clean">
              <CheckCircleFilled />
              <b>未发现结构质量问题</b>
              <span>需求点粒度、描述完整性与分类都在健康范围内。</span>
            </div>
          )}
        </>
      )}
      {!loading && !report && <Empty description="暂无体检结果" className="quality-empty" />}
    </Drawer>
  );
}
