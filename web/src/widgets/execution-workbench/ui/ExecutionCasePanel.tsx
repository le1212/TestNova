/** 执行工作台左栏：当前用例快照、执行历史与记录删除。 */
import { Button, Empty, Space, Tag } from 'antd';
import { BugOutlined, DeleteOutlined, EditOutlined, LinkOutlined } from '@ant-design/icons';
import { CASE_STATUS_MAP, CaseExpectedText, CaseListText, NumberedText, stripStepIndex } from '../../../entities/case';
import { executionModeTag, RESULT_MAP } from '../../../entities/execution';
import { CaseInsight } from '../../../features/case-insight';
import { PRIORITY_MAP } from '../../../shared/config/priority';
import { formatDate } from '../../../shared/lib/date';
import { DangerConfirm } from '../../../shared/ui';
import { caseModulePath } from '../config/executionWorkbench';
import type { ExecutionWorkbenchModel } from '../model/useExecutionWorkbench';
import type { ExecutionWorkbenchActions } from '../model/useExecutionActions';

interface ExecutionCasePanelProps {
  wb: ExecutionWorkbenchModel;
  actions: ExecutionWorkbenchActions;
}

export function ExecutionCasePanel({ wb, actions }: ExecutionCasePanelProps) {
  const {
    caseItem,
    cases,
    idx,
    scopePosition,
    instanceProgress,
    roundWritable,
    canEditCaseItem,
    setMaintainOpen,
    caseHistory,
    version,
    roundId,
    setSelectedHistoryRecord,
    caseScrollRef,
  } = wb;
  const custom = caseItem?.custom || {};
  const modulePath = caseModulePath(caseItem || {});

  return (
    <div className="exec-content-scroll" ref={caseScrollRef}>
      {!caseItem ? (
        <div className="exec-empty-state">
          该轮次暂无用例，请先在版本中圈定用例集
        </div>
      ) : (
        <>
        <article className="exec-case-card">
          <div className="exec-case-heading">
            <h2>{caseItem.title}</h2>
            <div className="exec-case-heading-side">
              {roundWritable && canEditCaseItem && (
                <Button
                  size="small"
                  type="link"
                  icon={<EditOutlined />}
                  className="exec-case-maintain-entry"
                  onClick={() => setMaintainOpen(true)}
                >
                  维护用例
                </Button>
              )}
              <Space className="exec-case-tags" size={4} wrap>
                <Tag color={PRIORITY_MAP[caseItem.priority]} style={{ marginInlineEnd: 0 }}>{caseItem.priority}</Tag>
                {caseItem.endpoint_name && (
                  <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                    {caseItem.endpoint_name}{instanceProgress ? ` · ${instanceProgress.index}/${instanceProgress.total}` : ''}
                  </Tag>
                )}
                <Tag style={{ marginInlineEnd: 0, background: '#f3f5f8', border: 'none' }}>
                  {modulePath || '未分类'}
                </Tag>
                {caseItem.type && <Tag style={{ marginInlineEnd: 0 }}>{caseItem.type}</Tag>}
                <Tag style={{ marginInlineEnd: 0 }}>{CASE_STATUS_MAP[caseItem.status] || caseItem.status}</Tag>
                {caseItem.tags?.map((t: string) => <Tag key={t} style={{ background: '#f3f5f8', border: 'none', marginInlineEnd: 0 }}>{t}</Tag>)}
              </Space>
            </div>
          </div>
          <div className="exec-case-meta">
            <span className="exec-case-position">第 {idx + 1} / {cases.length} 条</span>
            {scopePosition && <span className="exec-case-position">范围内第 {scopePosition.index} / {scopePosition.total} 条</span>}
            <span className="mono">{caseItem.external_id || `PROJECT-GENERAL-${String(caseItem.id).padStart(6, '0')}`}</span>
            <span>负责人：{caseItem.author || '—'}</span>
            <span>更新：{caseItem.updated_at?.slice(0, 16)}</span>
          </div>

          <CaseInsight caseId={caseItem.id} />

          {caseItem.precondition && (
            <section className="exec-case-section"><h3>前置条件</h3><div className="exec-case-block"><CaseListText value={caseItem.precondition} /></div></section>
          )}

          {custom.test_data && (
            <section className="exec-case-section"><h3>测试数据</h3><div className="exec-case-block"><NumberedText value={custom.test_data} /></div></section>
          )}

          <section className="exec-case-section">
            <h3>测试步骤</h3>
            {(caseItem.steps || []).map((s: string, i: number) => (
              <div className="exec-step" key={i}>
                <span className="idx">{i + 1}</span>
                <span>{stripStepIndex(s)}</span>
              </div>
            ))}
            {!caseItem.steps?.length && <div className="muted" style={{ fontSize: 13 }}>无步骤</div>}
          </section>

          <section className="exec-case-section"><h3>预期结果</h3><div className="exec-expected-block"><CaseExpectedText value={caseItem.expected || '—'} steps={caseItem.steps} /></div></section>

          {custom.remark && (
            <section className="exec-case-section"><h3>备注</h3><div className="exec-case-block"><NumberedText value={custom.remark} /></div></section>
          )}
        </article>

        <section className="exec-history" aria-label="执行历史">
          <div className="exec-history-head">
            <h3>执行历史</h3>
            <span>{caseHistory.length} 条记录，按最近执行时间排序</span>
          </div>
          {!caseHistory.length ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未产生执行记录" className="exec-history-empty" />
          ) : (
            <div className="exec-history-list">
              {caseHistory.map((h) => (
                <article
                  key={h.id}
                  className="exec-history-row"
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedHistoryRecord(h)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedHistoryRecord(h);
                    }
                  }}
                >
                  <div className="exec-history-card-head">
                    <div className="exec-history-card-status">
                      <Tag className="exec-history-result-tag" color={RESULT_MAP[h.result]?.color}>
                        {RESULT_MAP[h.result]?.label || h.result}
                      </Tag>
                      <strong>{executionModeTag(h.execution_mode).label}</strong>
                    </div>
                    {roundWritable && h.round_id === Number(roundId) && (
                      <span className="exec-history-delete" onClick={(event) => event.stopPropagation()}>
                        <DangerConfirm title="删除该条执行记录？" description="删除后该次执行结果将不再计入统计" onConfirm={() => actions.onDeleteRecord(h.id)}>
                          <Button type="text" size="small" danger icon={<DeleteOutlined />} aria-label="删除执行记录" />
                        </DangerConfirm>
                      </span>
                    )}
                  </div>
                  <div className="exec-history-card-meta">
                    <span className="exec-history-version" title={h.version_name || version?.name || '未知版本'}>{h.version_name || version?.name || '未知版本'}</span>
                    <span className="exec-history-executor">{h.executor || '未署名执行人'}</span>
                    <time className="exec-history-time" dateTime={h.executed_at}>{formatDate(h.executed_at, 'YYYY-MM-DD HH:mm')}</time>
                    {Number(h.duration_ms || 0) > 0 && <span className="exec-history-duration">{(h.duration_ms / 1000).toFixed(1)}s</span>}
                  </div>
                  {Boolean(h.defect_url || h.defect_id || h.note || h.attachments?.length) && (
                    <div className="exec-history-detail">
                    {h.note && <span className="exec-history-note-indicator">备注已记录</span>}
                    {h.defect_url && (
                      <a href={h.defect_url} target="_blank" rel="noopener noreferrer" className="exec-history-defect">
                          <LinkOutlined /> 打开缺陷链接
                      </a>
                    )}
                    {h.defect_id && (
                      <a href={`/defects?open=${h.defect_id}`} className="exec-history-defect">
                        <BugOutlined /> {h.defect_no || `内部缺陷 #${h.defect_id}`} {h.defect_status ? `· ${h.defect_status}` : ''}
                      </a>
                    )}
                    {!h.note && h.attachments?.length > 0 && <span className="muted">包含附件</span>}
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
        </>
      )}
    </div>
  );
}
