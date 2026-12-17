/** 用例详情页：展示用例上下文、自动化配置、执行日志与历史记录。 */
import {
  useEffect,
  useMemo,
  useState } from 'react';
import {
  Button,
  Descriptions,
  Drawer,
  Tag,
  App as AntApp,
  Space,
  Spin,
  Image,
  Tooltip,
  Empty,
} from 'antd';
import {
  RollbackOutlined, EditOutlined, DeleteOutlined, LinkOutlined,
  ArrowLeftOutlined, ArrowRightOutlined, DownOutlined, UpOutlined,
  ThunderboltOutlined, CopyOutlined, MessageOutlined, RobotOutlined,
} from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { deleteCaseRecord } from '../api/caseDetail';
import { useCaseDetailData } from '../model/useCaseDetailData';
import { useCaseDetailNavigation } from '../model/useCaseDetailNavigation';
import CaseHistoryDetail from './CaseHistoryDetail';
import { formatDate } from '../../../shared/lib/date';
import { can } from '../../../shared/lib/permissions';
import { useStore } from '../../../entities/session';
import { executionModeTag, RESULT_MAP } from '../../../entities/execution';
import { PRIORITY_MAP } from '../../../shared/config/priority';
import { CASE_STATUS_MAP } from '../../../entities/case';
import { CaseInsight } from '../../../features/case-insight';
import { DangerConfirm, UserAvatar } from '../../../shared/ui';
import { CaseTransferModal } from '../../../features/case-transfer';
import { CaseCollaborationDrawer } from '../../../features/case-collaboration';
import { CaseExecutabilityCheck } from '../../../features/case-executability';
import { CaseImproveModal } from '../../../features/case-improve';
import { CaseNavPopover } from '../../../features/case-navigation';
import { useCaseExecutionImprove } from '../model/useCaseExecutionImprove';

import { CaseExpectedText, CaseListText, NumberedText, stripStepIndex } from '../../../entities/case';

function formatDuration(value: unknown) {
  const duration = Number(value || 0);
  return duration > 0 ? `${(duration / 1000).toFixed(1)}s` : '—';
}

function historyModeLabel(history: any) {
  return executionModeTag(history.execution_mode).label;
}

const REQUIREMENT_FACT_RE = /(新增[^，。；;]*|编辑[^，。；;]*|删除[^，。；;]*|超级管理员|管理员|显示顺序|启用|禁用|同步更新[^，。；;]*|不影响[^，。；;]*|必须|不得|只能|应当|需要)/g;

function renderRequirementText(value: string, className = '') {
  const normalized = String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/\s*(?=\d+[.。)）]\s*)/g, '\n')
    .replace(/\s*(?=[①②③④⑤⑥⑦⑧⑨⑩])/g, '\n');
  const blocks = normalized.split(/\n+/).map((item) => item.trim()).filter(Boolean);
  return (
    <div className={className}>
      {blocks.map((block, index) => {
        const parts = block.split(REQUIREMENT_FACT_RE);
        const isFact = (part: string) => {
          REQUIREMENT_FACT_RE.lastIndex = 0;
          return REQUIREMENT_FACT_RE.test(part);
        };
        const isRule = /^\d+[.。)）]/.test(block) || /^[①②③④⑤⑥⑦⑧⑨⑩]/.test(block);
        return (
          <div className={isRule ? 'requirement-rule' : 'requirement-text-line'} key={`${index}-${block.slice(0, 20)}`}>
            {parts.map((part, partIndex) => isFact(part) ? <strong key={partIndex}>{part}</strong> : <span key={partIndex}>{part}</span>)}
          </div>
        );
      })}
    </div>
  );
}

export default function CaseDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { message } = AntApp.useApp();
  const [searchParams] = useSearchParams();
  const { user, project } = useStore();
  const caseFilters = useStore((s) => s.caseFilters);
  const fromCases = searchParams.get('from') === 'cases';
  const detailData = useCaseDetailData(id);
  const {
    detail,
    linkedScenarios,
    linkedScenariosFailed,
    loading,
    retryLinkedScenarios,
  } = detailData;
  const navigation = useCaseDetailNavigation({
    id,
    detail,
    fromCases,
    filters: detail && fromCases ? caseFilters[detail.project_id]?.filters : undefined,
    refreshKey: detailData.loadVersion,
  });
  const { caseIds, loading: navigationLoading } = navigation;
  const [activeHistory, setActiveHistory] = useState<any>(null);
  const [requirementExpanded, setRequirementExpanded] = useState(false);
  const [histExpanded, setHistExpanded] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [collabOpen, setCollabOpen] = useState(false);
  const { executionImprove, generate: generateExecutionImprove, reset: resetExecutionImprove } = useCaseExecutionImprove(id);
  const refreshCaseDetail = detailData.refresh;

  const reloadCaseDetail = () => {
    setRequirementExpanded(false);
    setHistExpanded(false);
    setActiveHistory(null);
    resetExecutionImprove();
    void detailData.refresh();
  };

  useEffect(() => {
    setRequirementExpanded(false);
    setHistExpanded(false);
    setActiveHistory(null);
  }, [id]);

  const curIdx = caseIds.findIndex((caseId) => caseId === Number(id));
  const fromCasesQuery = searchParams.get('from') === 'cases' ? '?from=cases' : '';
  // 序列按 ID 倒序；按钮方向按页面列表的上方/下方移动。
  const canGoPrev = !navigationLoading && curIdx > 0;
  const canGoNext = !navigationLoading && curIdx >= 0 && curIdx < caseIds.length - 1;
  // 当前用例不在筛选结果里（例如筛选条件已变化）时禁用上下条，不回退到全量列表
  const goPrev = () => {
    if (!canGoPrev) return;
    const target = caseIds[curIdx - 1];
    if (target) navigate(`/cases/${target}${fromCasesQuery}`, { replace: true });
  };
  const goNext = () => {
    if (!canGoNext) return;
    const target = caseIds[curIdx + 1];
    if (target) navigate(`/cases/${target}${fromCasesQuery}`, { replace: true });
  };

  const onDelete = async () => {
    if (!detail) return;
    await deleteCaseRecord(detail.id);
    message.success('用例已删除');
    navigate('/cases');
  };

  const custom = detail?.custom || {};
  const extraItems = useMemo(() => {
    const items: { key: string; label: string; value: any }[] = [];
    if (custom.tester) items.push({ key: 'tester', label: '测试人', value: custom.tester });
    if (custom.case_level) items.push({ key: 'case-level', label: '用例级别', value: custom.case_level });
    if (custom.scenario) items.push({ key: 'scenario', label: '场景', value: custom.scenario });
    if (custom.design_tech) items.push({ key: 'design-tech', label: '设计技术', value: custom.design_tech });
    if (custom.smoke_test) items.push({ key: 'smoke-test', label: '是否冒烟测试', value: custom.smoke_test });
    return items;
  }, [custom]);

  if (loading && !detail) {
    return <div className="case-detail-loading"><Spin size="large" /></div>;
  }
  if (!detail) {
    return <div className="case-detail-error"><Empty description="用例不存在或已被删除" /><Button onClick={() => navigate('/cases')}>返回用例库</Button></div>;
  }

  const modulePath = [detail.module1_name, detail.module2_name, detail.module3_name].filter(Boolean).join(' / ') || '未分类';
  const visibleHistory = histExpanded ? detail.history || [] : (detail.history || []).slice(0, 5);
  const positionLabel = curIdx >= 0 ? `${curIdx + 1} / ${caseIds.length}` : '—';
  const canEditCase = Boolean(user && (can(user, project, 'case.write') || String(detail.author || '').trim() === user.display_name.trim()));
  // 只有负责人/管理员能应用改进稿；自动化记录的证据是日志而非人工备注，首版不提供入口
  const canOptimizeHistory = Boolean(
    activeHistory
    && canEditCase
    && activeHistory.execution_mode !== 'automation'
    && (String(activeHistory.note || '').trim() !== '' || ['failed', 'blocked', 'skipped'].includes(String(activeHistory.result)))
  );

  return (
    <div className="case-detail-page">
      <div className="page-header case-detail-page-header">
        <div className="case-detail-page-heading">
          <Tooltip title="返回用例库"><Button type="text" icon={<RollbackOutlined />} aria-label="返回用例库" onClick={() => navigate('/cases')} /></Tooltip>
          <div>
            <h2 className="page-title">用例详情</h2>
            <div className="page-sub">编号 {detail.external_id || `PROJECT-GENERAL-${String(detail.id).padStart(6, '0')}`}</div>
          </div>
        </div>
        <Space wrap size={8}>
          <Tooltip title="留言与动态"><Button type="text" icon={<MessageOutlined />} aria-label="留言与动态" onClick={() => setCollabOpen(true)} /></Tooltip>
          <Button icon={<ThunderboltOutlined />} disabled={!(linkedScenarios?.length || 0)} onClick={() => window.open('/automation', '_blank')}>自动化测试</Button>
          <Button icon={<CopyOutlined />} onClick={() => setTransferOpen(true)}>复制/移动</Button>
          {canEditCase && <Button icon={<EditOutlined />} onClick={() => navigate(`/cases/${detail.id}/edit`)}>编辑</Button>}
          <DangerConfirm title="删除用例？" description="删除后将进入回收站，可恢复执行记录。" onConfirm={onDelete}>
            <Button danger icon={<DeleteOutlined />}>删除</Button>
          </DangerConfirm>
        </Space>
      </div>

      <div className="case-detail-workspace">
        <div className="case-detail-title-row">
          <div className="case-detail-title-block">
            <h1>{detail.title}</h1>
            <div className="case-detail-tags" aria-label="用例标签">
              <Tag color={PRIORITY_MAP[detail.priority]}>{detail.priority}</Tag>
              <Tag>{modulePath}</Tag>
              {detail.type && <Tag>{detail.type}</Tag>}
              <Tag color={detail.status === 'active' ? 'success' : 'default'}>{CASE_STATUS_MAP[detail.status] || detail.status}</Tag>
              {(linkedScenarios?.length || 0) > 0 && <Tag color="blue">{`自动化 · ${linkedScenarios?.length} 个场景`}</Tag>}
              {detail.scenario_name && (
                <Tooltip title={`业务场景 E2E 用例：${detail.scenario_name}`}>
                  <Tag color="geekblue" className="case-detail-scenario-tag">场景 · {detail.scenario_name}</Tag>
                </Tooltip>
              )}
              {detail.tags?.map((tag: string) => <Tag key={tag}>{tag}</Tag>)}
            </div>
          </div>
          <nav className="case-detail-record-nav" aria-label="用例导航">
            <Button type="link" size="small" disabled={!canGoPrev} onClick={goPrev}>
              <ArrowLeftOutlined /> 上一条
            </Button>
            <CaseNavPopover
              projectId={detail.project_id}
              currentId={detail.id}
              fromCases={fromCases}
              filters={caseFilters[detail.project_id]?.filters}
              enabled={curIdx >= 0}
              onJump={(target) => navigate(`/cases/${target}${fromCasesQuery}`, { replace: true })}
            >
              <button type="button" className="case-detail-position" title="点击查看与定位当前范围内的用例">
                {navigationLoading ? <Spin size="small" /> : positionLabel}
              </button>
            </CaseNavPopover>
            <Button type="link" size="small" disabled={!canGoNext} onClick={goNext}>
              下一条 <ArrowRightOutlined />
            </Button>
          </nav>
        </div>
        <div className="case-detail-meta">
          <span>负责人：{detail.author || '—'}</span>
          <span>涉及端：{detail.endpoints?.length ? detail.endpoints.map((e: any) => e.name).join('、') : '不分端'}</span>
          <span>创建：{detail.created_at?.slice(0, 16) || '—'}</span>
          <span>更新：{detail.updated_at?.slice(0, 16) || '—'}</span>
        </div>

        <div className="case-detail-layout">
          <main className="case-detail-main">
            {/* 用例内容是详情页的重心，置顶展示；需求上下文与 AI 面板作为补充紧随其后 */}
            <section className="case-detail-panel case-detail-content-panel" aria-label="用例内容">
              <div className="case-detail-section-title case-detail-content-title"><strong>用例内容</strong></div>
              {detail.precondition && (
                <div className="case-detail-content-row"><strong>前置条件</strong><div><CaseListText value={detail.precondition} /></div></div>
              )}
              {custom.test_data && (
                <div className="case-detail-content-row"><strong>测试数据</strong><div><NumberedText value={custom.test_data} /></div></div>
              )}
              <div className="case-detail-content-row">
                <strong>测试步骤</strong>
                <div className="case-detail-step-list">
                  {(detail.steps || []).map((step: string, index: number) => <div key={`${index}-${step}`}>{index + 1}. {stripStepIndex(step)}</div>)}
                </div>
              </div>
              <div className="case-detail-content-row case-detail-expected-row"><strong>预期结果</strong><div><CaseExpectedText value={detail.expected || '—'} steps={detail.steps} /></div></div>
              {custom.remark && <div className="case-detail-content-row"><strong>备注</strong><div><NumberedText value={custom.remark} /></div></div>}
            </section>

            {detail.requirement && (
              <details
                className="case-detail-panel case-detail-requirement"
                open={requirementExpanded}
                onToggle={(event) => setRequirementExpanded(event.currentTarget.open)}
              >
                <summary className="case-detail-panel-summary">
                  <div>
                    <span className="case-detail-eyebrow">关联需求</span>
                    <strong>{detail.requirement.point_title}</strong>
                  </div>
                  <div className="case-detail-summary-end">
                    <Tag color="blue">需求点 #{detail.requirement.point_id}</Tag>
                    {requirementExpanded ? <UpOutlined /> : <DownOutlined />}
                  </div>
                </summary>
                <div className="case-detail-requirement-body">
                  {detail.requirement.point_description && <div><span className="case-detail-field-label">核心规则</span>{renderRequirementText(detail.requirement.point_description, 'case-requirement-rules')}</div>}
                  <div className="case-detail-requirement-document"><span className="case-detail-field-label">来源文档</span><strong>{detail.requirement.name}</strong>{detail.requirement.version && <span className="muted"> · {detail.requirement.version}</span>}</div>
                  {(detail.requirement.document_sources || []).length > 0 && (
                    <details className="case-requirement-source">
                      <summary>检索命中的需求原文 <span className="muted">（{detail.requirement.document_sources.length} 个片段）</span></summary>
                      <div className="case-requirement-source-list">
                        {detail.requirement.document_sources.map((source: any, index: number) => (
                          <article className="case-requirement-source-item" key={`${source.source_id}-${index}`}>
                            <div className="case-requirement-source-meta"><strong>{source.title || `原文片段 ${index + 1}`}</strong><span>相关度 {Math.round(Number(source.score || 0) * 100)}%</span></div>
                            {renderRequirementText(source.content || source.excerpt || '')}
                          </article>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </details>
            )}

            <section className="case-detail-panel case-detail-recommendation" aria-label="测试建议">
              <CaseInsight caseId={detail.id} />
            </section>

            {/* AI 评审可执行性检查：与生成式测试建议并列的判断入口；改进稿应用后刷新用例内容 */}
            <CaseExecutabilityCheck
              caseId={detail.id}
              key={detail.id}
              canEdit={canEditCase}
              current={{ precondition: detail.precondition || '', steps: detail.steps || [], expected: detail.expected || '' }}
              onApplied={reloadCaseDetail}
            />

            {linkedScenariosFailed && (
              <section className="case-detail-panel case-detail-automation-config" aria-label="关联自动化场景加载失败">
                <div className="case-detail-panel-header">
                  <div className="case-detail-section-title"><strong>关联自动化场景</strong><span className="muted">加载失败，与「无关联场景」不同</span></div>
                  <Button
                    type="link"
                    size="small"
                    onClick={() => retryLinkedScenarios(Number(id))}
                  >
                    重试
                  </Button>
                </div>
              </section>
            )}

            {(linkedScenarios?.length || 0) > 0 && (
              <section className="case-detail-panel case-detail-automation-config" aria-label="关联自动化场景">
                <div className="case-detail-panel-header">
                  <div className="case-detail-section-title"><strong>关联自动化场景</strong></div>
                  <Button type="link" size="small" onClick={() => window.open('/automation', '_blank')}>打开自动化测试</Button>
                </div>
                <div className="case-detail-automation-summary">
                  {(linkedScenarios || []).map((scenario) => (
                    <Tag key={scenario.id} color={scenario.last_result === 'passed' ? 'success' : scenario.last_result === 'failed' ? 'error' : 'default'}>
                      {scenario.name} · {{ steps: '步骤', script: '脚本', api: '接口' }[scenario.format] || scenario.format}{scenario.revision_no ? ` · v${scenario.revision_no}` : ''}
                    </Tag>
                  ))}
                </div>
              </section>
            )}

            {extraItems.length > 0 && (
              <section className="case-detail-panel case-detail-extra-panel" aria-label="扩展信息">
                <div className="case-detail-section-title"><strong>扩展信息</strong><span>导入保留字段</span></div>
                <Descriptions column={1} size="small" bordered items={extraItems.map((item) => ({ key: item.key, label: item.label, children: <div style={{ whiteSpace: 'pre-wrap' }}>{item.value}</div> }))} />
              </section>
            )}
          </main>

          <aside className="case-detail-history" aria-label="执行历史">
            <div className="case-detail-history-header"><h2>执行历史</h2><span>{detail.history?.length || 0} 次</span></div>
            {!detail.history?.length ? (
              <Empty description="暂无执行记录" className="case-detail-history-empty" />
            ) : (
              <>
                <div className="case-detail-history-list">
                  {visibleHistory.map((history: any) => {
                    const result = RESULT_MAP[history.result];
                    return (
                      <article
                        className={`case-history-card${activeHistory?.id === history.id ? ' is-active' : ''}`}
                        key={history.id}
                        role="button"
                        tabIndex={0}
                        title="查看执行详情"
                        onClick={() => setActiveHistory(history)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setActiveHistory(history);
                          }
                        }}
                      >
                        <div className="case-history-card-head">
                          <span className="case-history-dot" style={{ background: result?.color }} aria-hidden />
                          <strong className="case-history-card-title">{result?.label || history.result}<span className="case-history-card-mode"> · {historyModeLabel(history)}</span></strong>
                          <Tag className="case-history-version">{history.execution_mode === 'automation' ? '版本执行' : (history.version_name || '版本执行')}</Tag>
                        </div>
                        <div className="case-history-card-meta">
                          {history.execution_mode !== 'automation' && <UserAvatar name={history.executor} size={16} style={{ marginInlineEnd: 5, verticalAlign: '-3px' }} />}
                          {history.execution_mode === 'automation' ? 'automation' : (history.executor || '未署名执行人')} · {formatDate(history.executed_at, 'MM-DD HH:mm')} · {formatDuration(history.duration_ms)}
                        </div>
                        {(history.defect_id || history.defect_url) && <div className="case-history-card-defect"><Tag color="error">存在缺陷</Tag></div>}
                      </article>
                    );
                  })}
                </div>
                {detail.history.length > 5 && (
                  <Button type="link" size="small" className="case-detail-history-expand" onClick={() => setHistExpanded((current) => !current)}>
                    {histExpanded ? '收起' : `展开全部（${detail.history.length} 条）`}
                  </Button>
                )}
              </>
            )}
          </aside>
        </div>
      </div>
      <CaseCollaborationDrawer caseId={detail.id} open={collabOpen} onClose={() => setCollabOpen(false)} />
      <Drawer
        title="执行详情"
        placement="right"
        width={520}
        open={Boolean(activeHistory)}
        onClose={() => setActiveHistory(null)}
        destroyOnHidden
      >
        {activeHistory && (
          <CaseHistoryDetail
            history={activeHistory}
            canOptimize={canOptimizeHistory}
            optimizing={executionImprove.generating}
            onOptimize={(historyId) => void generateExecutionImprove(detail.id, historyId)}
          />
        )}
      </Drawer>
      <CaseImproveModal
        key={executionImprove.draft?.id ?? (executionImprove.generating ? 'execution-improve-generating' : 'execution-improve-empty')}
        title="基于执行记录的改进稿"
        caseId={detail.id}
        current={{ precondition: detail.precondition || '', steps: detail.steps || [], expected: detail.expected || '' }}
        draft={executionImprove.draft}
        generating={executionImprove.generating}
        onClose={resetExecutionImprove}
        onApplied={() => {
          resetExecutionImprove();
          void refreshCaseDetail();
        }}
      />
      <CaseTransferModal
        caseIds={[detail.id]}
        sourceProjectId={detail.project_id}
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        onDone={(mode) => { if (mode === 'move') navigate('/cases'); }}
      />
    </div>
  );
}
