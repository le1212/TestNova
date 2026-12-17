/** 需求管理：文档列表与需求点工作台。
 *  信息架构按"缺口驱动"组织：驾驶舱看缺口 → 需求点列表定位 → 就地展开追溯链 → 工作台补齐。 */
import { Button, Input, Select, Space, Tag, App as AntApp, Tooltip, Empty } from 'antd';
import { CheckCircleOutlined, FileTextOutlined, PlusOutlined, RobotOutlined, SearchOutlined, ThunderboltOutlined } from '@ant-design/icons';


import MindMap from './MindMap';
import { RequirementEndpointReview } from '../../../features/requirement-endpoint-review';

import RequirementPointExpanded from './RequirementPointExpanded';
import RequirementPointsTable from './RequirementPointsTable';
import RequirementCoverageHeader from './RequirementCoverageHeader';
import type { RequirementsView } from '../model/requirementsView';
import { DOC_SORT_OPTIONS, EMPTY_POINT_FILTER, POINT_SORT_OPTIONS } from '../model/requirementsShared';
import KeywordSearchInput from './KeywordSearchInput';
import { PRIORITY_OPTIONS, STATUS_MAP } from '../../../entities/requirement';


export default function RequirementsPanes({ view }: { view: RequirementsView }) {
  const {
    project,
    docs,
    docId,
    setDocId,
    docKeyword,
    setDocKeyword,
    setProtoDraftOpen,
    docSort,
    setDocSort,
    points,
    pointLoading,
    pointsScrollY,
    pointFilter,
    setPointFilter,
    pointPage,
    setPointPage,
    pointSort,
    setPointSort,
    selectedPointIds,
    setSelectedPointIds,
    expandedPointIds,
    setBatchGenOpen,
    setBatchGenPointIds,
    setBatchGenTaskId,
    qualityReport,
    setQualityOpen,
    setSummaryOpen,
    docSummaryStatus,
    setMapOpen,
    setScenarioOpen,
    pointsTableRef,
    detailPaneRef,
    loadDocs,
    openProtoViewer,
    loadQuality,
    requestDeleteDoc,
    deletePoint,
    setPointStatus,
    batchSetPointStatus,
    handleExpandPoint,
    openWorkbench,
    openPointDetail,
    exportDoc,
    current,
    stat,
    coverageRate,
    missingTestPoints,
    docsView,
    categoryOptions,
    filteredPoints,
    setCoverageFilter,
    toggleConfirmedFilter,
    filterChips,
    hasActiveFilter,
    openDocEditor,
    openRawReader,
    editPoint,
    openRawForPoint,
    changeKeyword,
    renderExpanded,
    createPoint,
  } = view;
  return (
<>
      <div className="split-workspace requirements-workspace">
        {/* 左侧：需求文档列表 */}
        <aside className="list-pane requirements-document-pane">
          <div className="requirements-pane-head">
            <span>需求文档</span>
            <span className="requirements-pane-count">{docs.length}</span>
            {project && <RequirementEndpointReview projectId={project.id} onChanged={loadDocs} />}
          </div>
          {docs.length > 0 && (
            <div className="requirements-pane-tools">
              <Input
                size="small"
                allowClear
                prefix={<SearchOutlined />}
                placeholder="搜索文档"
                value={docKeyword}
                onChange={(event) => setDocKeyword(event.target.value)}
              />
              <Select size="small" value={docSort} onChange={setDocSort} options={DOC_SORT_OPTIONS} aria-label="文档排序" />
            </div>
          )}
          <div className="requirements-document-list">
            {!docs.length ? (
              <Empty
                description="暂无需求文档"
                className="requirements-doc-empty"
              >
                <Button icon={<FileTextOutlined />} onClick={() => setProtoDraftOpen(true)}>
                  从原型生成需求文档
                </Button>
              </Empty>
            ) : !docsView.length ? (
              <Empty description="没有匹配的文档" className="requirements-doc-empty" />
            ) : (
              docsView.map((d) => {
                const docTotal = d.point_count || 0;
                const docCovered = d.covered_count || 0;
                const docRate = docTotal ? Math.round((docCovered / docTotal) * 100) : 0;
                const docUncovered = docTotal - docCovered;
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => setDocId(d.id)}
                    className={`requirement-document-card${docId === d.id ? ' is-selected' : ''}`}
                  >
                    <span className="requirement-document-card-head">
                      <span className="requirement-document-name">{d.name}</span>
                      <span className="requirement-document-badge">{docTotal}</span>
                    </span>
                    <span className="requirement-document-meta">
                      {d.endpoint_name ? `${d.endpoint_name} · ` : ''}
                      {d.version ? `v${d.version} · ` : ''}
                      {docTotal === 0 ? '无需求点' : docUncovered ? `未覆盖 ${docUncovered}` : '已全部覆盖'}
                      {` · ${d.updated_at?.slice(0, 10) || '未记录更新时间'}`}
                    </span>
                    <span className="requirement-document-progress" aria-hidden="true">
                      <i style={{ width: `${docRate}%` }} />
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* 右侧：覆盖驾驶舱 + 需求点工作台 */}
        <section className="detail-pane requirements-detail-pane" ref={detailPaneRef}>
          {!current ? (
            <div className="requirements-empty-state">
              <Empty description="选择左侧需求文档，或新建 / 导入需求" />
            </div>
          ) : (
            <>
              <RequirementCoverageHeader
                doc={current}
                stat={stat}
                coverageRate={coverageRate}
                missingTestPoints={missingTestPoints}
                selectedPointCount={selectedPointIds.length}
                coveredFilterOn={pointFilter.coverage === 'covered'}
                uncoveredFilterOn={pointFilter.coverage === 'uncovered'}
                confirmedFilterOn={pointFilter.statuses.length === 1 && pointFilter.statuses[0] === 'confirmed'}
                qualityIssueCount={qualityReport ? qualityReport.issue_count : null}
                docSummaryStatus={docSummaryStatus}
                onOpenSummary={() => setSummaryOpen(true)}
                onShowCovered={() => setCoverageFilter('covered')}
                onShowUncovered={() => setCoverageFilter('uncovered')}
                onToggleConfirmed={toggleConfirmedFilter}
                onOpenQuality={() => { void loadQuality(); setQualityOpen(true); }}
                onOpenRaw={() => openRawReader(null)}
                onOpenMap={() => setMapOpen(true)}
                onOpenScenario={() => setScenarioOpen(true)}
                onOpenPrototypes={() => void openProtoViewer()}
                onExport={exportDoc}
                onEdit={() => openDocEditor(current)}
                onDelete={() => void requestDeleteDoc(current)}
                onExtract={() => openWorkbench(
                  // 有勾选时勾选优先：主按钮默认按勾选范围打开工作台，避免「勾了 A 却把未覆盖全提一遍」的串数据体感；
                  // 打开即预置提取范围，提取动作由用户在工作台里手动发起
                  selectedPointIds.length
                    ? { type: 'selected', selectedIds: selectedPointIds.map(Number) }
                    : { type: stat.uncovered ? 'uncovered' : missingTestPoints ? 'missing' : 'all' },
                )}
              />

              <div className="requirements-points-section">
                <div className="requirements-section-head">
                  <div>
                    <h4>需求点</h4>
                  </div>
                  <Space size={8}>
                    <Tooltip title="把当前筛选出的需求点加入勾选，便于批量确认或批量提取测试点">
                      <Button size="small" disabled={!filteredPoints.length} onClick={() => setSelectedPointIds(filteredPoints.map((p) => p.id))}>
                        勾选筛选结果（{filteredPoints.length}）
                      </Button>
                    </Tooltip>
                    <Button size="small" type="primary" ghost icon={<PlusOutlined />} onClick={createPoint}>添加需求点</Button>
                  </Space>
                </div>

                <div className="requirements-point-toolbar">
                  <KeywordSearchInput
                    className="requirements-toolbar-search"
                    placeholder="搜索需求点 / 描述"
                    value={pointFilter.keyword}
                    onChange={changeKeyword}
                  />
                  <Select
                    allowClear
                    placeholder="覆盖"
                    className="requirements-toolbar-coverage"
                    value={pointFilter.coverage || undefined}
                    onChange={(value) => setPointFilter((f) => ({ ...f, coverage: value || '' }))}
                    options={[{ value: 'uncovered', label: '未覆盖' }, { value: 'covered', label: '已覆盖' }]}
                  />
                  <Select
                    mode="multiple"
                    allowClear
                    maxTagCount={1}
                    placeholder="状态"
                    className="requirements-toolbar-select"
                    value={pointFilter.statuses}
                    onChange={(values) => setPointFilter((f) => ({ ...f, statuses: values }))}
                    options={Object.entries(STATUS_MAP).map(([value, item]) => ({ value, label: item.label }))}
                  />
                  <Select
                    mode="multiple"
                    allowClear
                    maxTagCount={1}
                    placeholder="优先级"
                    className="requirements-toolbar-select"
                    value={pointFilter.priorities}
                    onChange={(values) => setPointFilter((f) => ({ ...f, priorities: values }))}
                    options={PRIORITY_OPTIONS.map((v) => ({ value: v, label: v }))}
                  />
                  <Select
                    mode="multiple"
                    allowClear
                    maxTagCount={1}
                    placeholder="分类"
                    className="requirements-toolbar-select"
                    popupMatchSelectWidth={false}
                    value={pointFilter.categories}
                    onChange={(values) => setPointFilter((f) => ({ ...f, categories: values }))}
                    options={categoryOptions}
                  />
                  <Select
                    className="requirements-toolbar-sort"
                    value={pointSort}
                    onChange={setPointSort}
                    options={POINT_SORT_OPTIONS}
                    aria-label="排序方式"
                  />
                  <span className="requirements-toolbar-spacer" />
                  <span className="requirements-toolbar-count">{filteredPoints.length} / {stat.total} 条</span>
                </div>

                {hasActiveFilter && (
                  <div className="requirements-filter-chips">
                    {filterChips.map((chip) => (
                      <Tag key={chip.key} closable className="requirements-filter-chip" onClose={() => chip.onRemove()}>
                        {chip.label}
                      </Tag>
                    ))}
                    <Button size="small" type="link" onClick={() => setPointFilter(EMPTY_POINT_FILTER)}>清除全部</Button>
                  </div>
                )}

                {selectedPointIds.length > 0 && (
                  <div className="requirements-selection-bar">
                    <span className="requirements-selection-text">已选 <b>{selectedPointIds.length}</b> 个需求点</span>
                    <Button size="small" icon={<CheckCircleOutlined />} onClick={() => void batchSetPointStatus('confirmed')}>设为已确认</Button>
                    <Button size="small" icon={<RobotOutlined />} onClick={() => openWorkbench({ type: 'selected', selectedIds: selectedPointIds.map(Number) })}>提取测试点</Button>
                    <Button
                      size="small"
                      type="primary"
                      icon={<ThunderboltOutlined />}
                      onClick={() => {
                        setBatchGenPointIds(selectedPointIds.map(Number));
                        setBatchGenTaskId(null);
                        setBatchGenOpen(true);
                      }}
                    >
                      批量生成用例
                    </Button>
                    <Button size="small" type="link" onClick={() => setSelectedPointIds([])}>清除选择</Button>
                  </div>
                )}

                <div className="table-card requirements-points-table" ref={pointsTableRef}>
                  <RequirementPointsTable
                    points={filteredPoints}
                    loading={pointLoading}
                    scrollY={pointsScrollY}
                    page={pointPage}
                    selectedIds={selectedPointIds}
                    emptyText={hasActiveFilter ? '没有符合筛选条件的需求点' : '暂无需求点'}
                    expandedKeys={expandedPointIds}
                    onSelectIds={setSelectedPointIds}
                    onExpand={handleExpandPoint}
                    renderExpanded={renderExpanded}
                    onOpenPoint={openPointDetail}
                    onOpenRaw={openRawForPoint}
                    onStatusChange={setPointStatus}
                    onEditPoint={editPoint}
                    onDeletePoint={deletePoint}
                    onPageChange={setPointPage}
                  />
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* 需求文档编辑：原文可在此补充或更新，是阅读原文 / 原文定位 / 批注的数据来源 */}
</>
  );
}
