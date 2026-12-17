/** 覆盖对账展示区：摘要、疑似遗漏、未落用例、点内确认与明细折叠（纯展示，动作由父组件注入）。 */
import { Alert, Button, Collapse, Tag } from 'antd';
import { LinkOutlined, PlusOutlined, RobotOutlined } from '@ant-design/icons';
import type { CaseLinkSuggestion, CoverageAuditResult, CoverageAuditSegment, CoverageCaseGap } from '../model/types';

function auditItemClass(status: CoverageAuditSegment['status']): string {
  if (status === 'gap') return 'is-gap';
  if (status === 'review') return 'is-review';
  return '';
}

/** 原文本身带「2.」「-」这类列表标记时，避免和条目号叠成「12. 2.」。 */
function displaySegmentText(text: string): string {
  return text.replace(/^\s*(?:\d+[.、)．]|[-•·])\s*/, '');
}


interface SegmentItemProps {
  segment: CoverageAuditSegment;
  actionKey: string | null;
  onAdd: (segment: CoverageAuditSegment) => void;
  onIgnore: (segment: CoverageAuditSegment) => void;
}

export function CoverageSegmentItem({ segment, actionKey, onAdd, onIgnore }: SegmentItemProps) {
  return (
<div key={segment.no} className={`requirements-audit-item ${auditItemClass(segment.status)}`}>
      <div className="requirements-audit-item-text">
        <span className="requirements-audit-item-no">#{segment.no}</span>
        {displaySegmentText(segment.text)}
      </div>
      <div className="requirements-audit-item-meta">
        {segment.requirement_point_titles.map((title) => <Tag key={`${segment.no}-${title}`} color="geekblue">{title}</Tag>)}
        {segment.test_point_count > 0 && (
          <span className="requirements-audit-item-stat">
            该点 {segment.test_point_count} 个测试点 / {segment.case_count} 条用例
          </span>
        )}
      </div>
      {segment.reason && <div className="requirements-audit-item-reason">{segment.reason}</div>}
      <div className="requirements-audit-item-actions">
        <Button size="small" icon={<PlusOutlined />} onClick={() => onAdd(segment)}>补测试点</Button>
        <Button
          size="small"
          type="text"
          loading={actionKey === `ignore:${segment.no}`}
          onClick={() => void onIgnore(segment)}
        >
          标记非测试内容
        </Button>
      </div>
    </div>
  );
}

export interface CoverageAuditResultViewProps {
  summary: CoverageAuditResult['summary'];
  result: CoverageAuditResult;
  gaps: CoverageAuditSegment[];
  reviews: CoverageAuditSegment[];
  nonTestable: CoverageAuditSegment[];
  covered: CoverageAuditSegment[];
  caseGapGroups: Array<{ pointId: number; pointTitle: string; caseCount: number; items: CoverageCaseGap[] }>;
  actionKey: string | null;
  onAdd: (segment: CoverageAuditSegment) => void;
  onIgnore: (segment: CoverageAuditSegment) => void;
  onLinkCases: (group: { pointId: number; pointTitle: string }) => void;
  onGenerateCasesForPoint?: (pointId: number, pointTitle: string) => void;
}

export function CoverageAuditResultView({
  summary,
  result,
  gaps,
  reviews,
  nonTestable,
  covered,
  caseGapGroups,
  actionKey,
  onAdd,
  onIgnore,
  onLinkCases,
  onGenerateCasesForPoint,
}: CoverageAuditResultViewProps) {
  return (
    <>
            <div className="requirements-audit-summary">
              <Tag>原文条目 {summary.total_segments}</Tag>
              <Tag color="green">直接覆盖 {summary.covered}</Tag>
              <Tag color={summary.review ? 'orange' : 'green'}>点内待确认 {summary.review}</Tag>
              <Tag color={summary.gaps ? 'red' : 'green'}>疑似遗漏 {summary.gaps}</Tag>
              <Tag>非测试内容 {summary.non_testable}</Tag>
              <Tag>测试点 {summary.test_points_total}</Tag>
              <Tag color={summary.test_points_without_cases ? 'red' : 'green'}>测试点未落用例 {summary.test_points_without_cases}</Tag>
              {summary.requirement_points_without_test_points > 0 && (
                <Tag color="red">需求点无测试点 {summary.requirement_points_without_test_points}</Tag>
              )}
              {result.cached && <Tag color="blue">缓存结果</Tag>}
            </div>
            <Alert
              className="requirements-audit-note"
              type="info"
              showIcon
              message="对账口径"
              description="先判断原文属于哪个需求点，再看该点测试点是否有原文摘录/设计字段直接引用这条规则；点内没有直接证据只算「待人工确认」，不再直接判成遗漏。测试点是否关联用例单独统计。"
            />
            {(summary.segments_truncated || summary.unmatched_truncated) && (
              <Alert
                className="requirements-audit-note"
                type="warning"
                showIcon
                message={summary.segments_truncated
                  ? '原文条目超过单次对账上限（1000 段），超出部分未核对；建议按章节拆分文档后分段对账'
                  : '未归属条目超出 AI 兜底规模（800 条），超出部分按「疑似遗漏」保留，请人工确认'}
              />
            )}

            <div className="requirements-audit-block">
              <div className="requirements-audit-block-head">
                <b>疑似遗漏</b>
                <span className="requirements-audit-block-hint">未被任何需求点提取，或所属需求点还没有测试点</span>
              </div>
              {gaps.length ? (
                <div className="requirements-audit-list">{gaps.map((segment) => <CoverageSegmentItem key={segment.no} segment={segment} actionKey={actionKey} onAdd={onAdd} onIgnore={onIgnore} />)}</div>
              ) : (
                <div className="requirements-audit-empty">没有发现真正的原文遗漏：每一条有验证价值的原文都已归属到需求点。</div>
              )}
            </div>

            <div className="requirements-audit-block">
              <div className="requirements-audit-block-head">
                <b>测试点未落用例（{summary.test_points_without_cases}）</b>
                <span className="requirements-audit-block-hint">这些测试点没有任何有效用例关联；可关联同需求点下已有用例，或按需求点生成</span>
              </div>
              {caseGapGroups.length ? (
                <div className="requirements-audit-groups">
                  {caseGapGroups.map((group) => (
                    <div key={group.pointId} className="requirements-audit-group">
                      <div className="requirements-audit-group-head">
                        <div className="requirements-audit-group-title">
                          <b>{group.pointTitle}</b>
                          <span>{group.items.length} 个测试点未关联 · 该点已有 {group.caseCount} 条用例</span>
                        </div>
                        <div className="requirements-audit-item-actions">
                          <Button
                            size="small"
                            icon={<LinkOutlined />}
                            loading={actionKey === `link:${group.pointId}`}
                            onClick={() => void onLinkCases(group)}
                          >
                            关联已有用例
                          </Button>
                          <Button
                            size="small"
                            icon={<RobotOutlined />}
                            onClick={() => onGenerateCasesForPoint?.(group.pointId, group.pointTitle)}
                            disabled={!onGenerateCasesForPoint}
                          >
                            生成用例
                          </Button>
                        </div>
                      </div>
                      <div className="requirements-audit-group-list">
                        {group.items.slice(0, 6).map((item) => (
                          <span key={item.test_point_id} className="requirements-audit-pill" title={item.title}>{item.title}</span>
                        ))}
                        {group.items.length > 6 && (
                          <span className="requirements-audit-pill is-more">另有 {group.items.length - 6} 个测试点</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="requirements-audit-empty">所有测试点都已关联用例。</div>
              )}
              {summary.case_gaps_truncated && (
                <Alert
                  className="requirements-audit-note"
                  type="warning"
                  showIcon
                  message="未落用例测试点超过单次返回上限（500 条），请先处理当前清单后重新对账"
                />
              )}
            </div>

            <Collapse
              ghost
              className="requirements-audit-more"
              items={[{
                key: 'review',
                label: `点内待人工确认（${reviews.length}）`,
                children: reviews.length ? (
                  <div className="requirements-audit-list">{reviews.map((segment) => <CoverageSegmentItem key={segment.no} segment={segment} actionKey={actionKey} onAdd={onAdd} onIgnore={onIgnore} />)}</div>
                ) : <div className="requirements-audit-empty">没有需要人工确认的点内规则。</div>,
              }]}
            />

            {result.point_gaps.length > 0 && (
              <div className="requirements-audit-block">
                <div className="requirements-audit-block-head">
                  <b>需求点缺口（{result.point_gaps.length}）</b>
                  <span className="requirements-audit-block-hint">在工作台切换到该需求点后提取测试点或生成用例</span>
                </div>
                <div className="requirements-audit-list">
                  {result.point_gaps.map((gap) => (
                    <div key={gap.requirement_point_id} className="requirements-audit-item">
                      <div className="requirements-audit-item-text">{gap.title}</div>
                      <div className="requirements-audit-item-reason">
                        {gap.reason}；已有测试点 {gap.test_point_count} 个，点级用例 {gap.case_count} 条
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <Collapse
              ghost
              className="requirements-audit-more"
              items={[{
                key: 'non_testable',
                label: `非测试内容（${nonTestable.length}）`,
                children: nonTestable.length ? (
                  <div className="requirements-audit-list">
                    {nonTestable.map((segment) => (
                      <div key={segment.no} className="requirements-audit-item">
                        <div className="requirements-audit-item-text">
                          <span className="requirements-audit-item-no">#{segment.no}</span>
                          {displaySegmentText(segment.text)}
                        </div>
                        {segment.reason && <div className="requirements-audit-item-reason">{segment.reason}</div>}
                      </div>
                    ))}
                  </div>
                ) : <div className="requirements-audit-empty">没有非测试内容条目。</div>,
              }, {
                key: 'covered',
                label: `已覆盖明细（${covered.length}）`,
                children: (
                  <div className="requirements-audit-list">
                    {covered.map((segment) => (
                      <div key={segment.no} className="requirements-audit-item">
                        <div className="requirements-audit-item-text">
                          <span className="requirements-audit-item-no">#{segment.no}</span>
                          {displaySegmentText(segment.text)}
                        </div>
                        <div className="requirements-audit-item-points">
                          <Tag color={segment.evidence === 'disposition' ? 'purple' : 'green'}>
                            {segment.evidence === 'disposition' ? '人工关联' : '原文/设计字段证据'}
                          </Tag>
                          {segment.requirement_point_titles.map((title) => <Tag key={`${segment.no}-p-${title}`}>{title}</Tag>)}
                          {segment.point_titles.map((title, index) => <Tag key={`${segment.no}-${index}`} color="blue">{title}</Tag>)}
                        </div>
                      </div>
                    ))}
                  </div>
                ),
              }]}
            />
    </>
  );
}
