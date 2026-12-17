/** 用例库工作区：模块导航、筛选、批量操作、导入导出与列设置。 */
import { useMemo, useState } from 'react';
import { Button, Dropdown, Empty, Popover, Select, Space, Tooltip } from 'antd';
import {
  AuditOutlined, CloseOutlined, CopyOutlined, DeleteOutlined, DownOutlined, ExportOutlined, FilterOutlined,
  FolderOpenOutlined, ImportOutlined, MenuUnfoldOutlined, MoreOutlined, PlusOutlined, RedoOutlined,
  ReloadOutlined, SaveOutlined, SettingOutlined,
} from '@ant-design/icons';
import { GrokBall, GROK_EMOTION, PageFrame, WorkspaceSection, ResizableTable, DangerConfirm } from '../../../shared/ui';

import { CASE_STATUS_MAP } from '../../../entities/case';
import { RESULT_MAP } from '../../../entities/execution';
import { exportCases } from '../api/caseLibrary';
import { COLUMN_WIDTHS, FILTER_LABELS, SINGLE_VALUE_FILTERS, TITLE_MIN_WIDTH } from '../config/caseLibrary';
import { buildCaseColumns, buildColumnMenu } from './caseColumns';
import CaseLibraryModals from './CaseLibraryModals';
import CaseModuleNav from './CaseModuleNav';
import KeywordSearch from './KeywordSearch';
import { useCaseLibrary } from '../model/useCaseLibrary';
import { useCaseReview } from '../model/useCaseReview';

export function CaseLibrary() {
  const model = useCaseLibrary();
  const review = useCaseReview({
    projectId: model.projectId,
    selected: model.selected,
    setSelected: model.setSelected,
    message: model.message,
  });
  const [exporting, setExporting] = useState(false);

  const onExport = async (format: string) => {
    if (exporting) return;
    setExporting(true);
    // message.loading 固定 key：4.7 万用例导出可达数十秒，给持续反馈防重复点击
    const hide = model.message.loading('正在导出用例...', 0);
    try {
      await exportCases(model.projectId as number, format);
      model.message.success('用例导出完成');
    } finally {
      hide();
      setExporting(false);
    }
  };
  const onUtility = (key: string) => {
    if (key === 'module') model.onOpenModuleManager();
    else if (key === 'dup') void model.onDupOpen();
    else if (key === 'trash') void model.openTrash();
    else if (key.startsWith('export-')) void onExport(key.slice(7));
  };

  const fixedWidth = model.visibleColumns.reduce((sum, key) => sum + (COLUMN_WIDTHS[key] || 0), 0)
    + (model.canWrite ? 44 + COLUMN_WIDTHS.operation : 0);
  const titleWidth = Math.max(TITLE_MIN_WIDTH, model.availableWidth - fixedWidth);
  const scrollX = fixedWidth + titleWidth;

  const columns = useMemo(() => buildCaseColumns({
    canWrite: model.canWrite,
    projectId: model.projectId as number,
    titleWidth,
    visibleColumns: model.visibleColumns,
    navigate: model.navigate,
    patchFilters: model.patchFilters,
    onTransferRow: (row: any) => { model.setSelected([row.id]); model.setTransferOpen(true); },
    onDeleteRow: model.confirmDeleteOne,
    onViewRow: (row: any) => model.navigate(`/cases/${row.id}?from=cases`),
  }), [model.canWrite, model.projectId, model.visibleColumns, titleWidth, model.navigate, model.patchFilters]);

  const columnMenu = buildColumnMenu(model.visibleColumns, model.onToggleColumn);

  const primaryFilters = (
    <>
      <KeywordSearch keyword={String(model.filters.keyword || '')} onCommit={model.onKeywordCommit} />
      <Select className="cases-f-priority" mode="multiple" allowClear maxTagCount="responsive" placeholder="优先级" popupMatchSelectWidth={false}
        value={model.filters.priorities} onChange={(value) => model.patchFilters({ priorities: value })}
        options={['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }))} />
      <Select className="cases-f-type" mode="multiple" allowClear maxTagCount="responsive" placeholder="类型" popupMatchSelectWidth={false}
        value={model.filters.types} onChange={(value) => model.patchFilters({ types: value })}
        options={['功能', '接口', '性能', '兼容', '安全'].map((value) => ({ value, label: value }))} />
      <Select className="cases-f-status" mode="multiple" allowClear maxTagCount="responsive" placeholder="状态" popupMatchSelectWidth={false}
        value={model.filters.statuses} onChange={(value) => model.patchFilters({ statuses: value })}
        options={Object.entries(CASE_STATUS_MAP).map(([value, label]) => ({ value, label }))} />
    </>
  );

  const advancedPanel = (
    <div className="cases-advanced-panel">
      <Select allowClear mode="multiple" maxTagCount="responsive" placeholder="业务域" value={model.filters.business_domain_ids}
        options={model.dimensions.domains.map((item) => ({ value: item.id, label: item.name }))}
        onChange={(value) => model.patchFilters({ business_domain_ids: value })} />
      <Select allowClear mode="multiple" maxTagCount="responsive" placeholder="涉及端" value={model.filters.endpoint_ids}
        options={model.dimensions.endpoints.map((item) => ({ value: item.id, label: item.name }))}
        onChange={(value) => model.patchFilters({ endpoint_ids: value })} />
      <Select allowClear mode="multiple" maxTagCount="responsive" placeholder="标签" value={model.filters.tags}
        options={model.tags.map((tag) => ({ value: tag, label: tag }))}
        onChange={(value) => model.patchFilters({ tags: value })} />
      <Select allowClear mode="multiple" maxTagCount="responsive" placeholder="负责人" value={model.filters.authors}
        options={model.authors.map((author) => ({ value: author.id, label: author.name }))}
        onChange={(value) => model.patchFilters({ authors: value })} />
      <Select allowClear placeholder="执行状态" value={model.filters.exec_status}
        options={[{ value: 'unexecuted', label: '未执行' }, ...Object.entries(RESULT_MAP).filter(([key]) => key !== 'unexecuted').map(([key, item]) => ({ value: key, label: item.label }))]}
        onChange={(value) => model.patchFilters({ exec_status: value || undefined })} />
      <Select allowClear placeholder="场景用例" value={model.filters.has_scenario}
        options={[{ value: 'yes', label: '仅 E2E 场景用例' }, { value: 'no', label: '仅普通用例' }]}
        onChange={(value) => model.patchFilters({ has_scenario: value || undefined })} />
      <Select allowClear placeholder="来源需求" value={model.filters.has_requirement}
        options={[{ value: 'yes', label: '已关联需求点' }, { value: 'no', label: '未关联需求点' }]}
        onChange={(value) => model.patchFilters({ has_requirement: value || undefined })} />
    </div>
  );

  const emptyText = model.loadError ? (
    <Empty className="cases-empty" description={
      <div className="cases-empty-copy">
        <div className="cases-empty-title">用例列表加载失败</div>
        <div className="cases-empty-hint">请检查网络后重试</div>
      </div>
    }>
      <Button type="primary" onClick={() => void model.reload()}>重试</Button>
    </Empty>
  ) : (
    <Empty className="cases-empty" image={<span className="cases-empty-icon">◎</span>} description={
      <div className="cases-empty-copy">
        <div className="cases-empty-title">{model.filterCount ? '没有匹配的用例' : '还没有用例'}</div>
        <div className="cases-empty-hint">{model.filterCount ? '试试减少筛选条件，或清除全部筛选' : '新建一条用例，或从 Excel / 禅道导入'}</div>
      </div>
    }>
      <Space>
        {model.filterCount > 0 && <Button onClick={model.clearFilters}>清除筛选</Button>}
        {model.canWrite && <Button type="primary" icon={<PlusOutlined />} onClick={() => model.navigate('/cases/new')}>新建用例</Button>}
      </Space>
    </Empty>
  );

  return (
    <PageFrame
      className="cases-page"
      title="用例库"
      subtitle={`${model.total} 条有效用例`}
      actions={
        <Space size={8}>
          <Tooltip title="AI 助手：基于当前页面问答与检索">
            <Button type="primary" ghost icon={<GrokBall emotion={GROK_EMOTION.curious} size={18} lite />} aria-label="AI 助手" onClick={() => model.setAiOpen(true)} />
          </Tooltip>
          {model.canWrite && <Button icon={<ImportOutlined />} onClick={() => model.setImportOpen(true)}>导入</Button>}
          <Dropdown menu={{ items: [
            { key: 'module', icon: <FolderOpenOutlined />, label: '模块管理' },
            { key: 'dup', icon: <CopyOutlined />, label: '重复用例检查' },
            { key: 'trash', icon: <DeleteOutlined />, label: '回收站' },
            { type: 'divider' as const },
            { key: 'export-xlsx', icon: <ExportOutlined />, label: '导出 xlsx' },
            { key: 'export-yaml', icon: <ExportOutlined />, label: '导出 yaml' },
            { key: 'export-csv', icon: <ExportOutlined />, label: '导出 csv' },
          ], onClick: ({ key }) => onUtility(key) }}>
            <Button icon={<MoreOutlined />} loading={exporting}>更多 <DownOutlined /></Button>
          </Dropdown>
          {model.canWrite && <Button type="primary" icon={<PlusOutlined />} onClick={() => model.navigate('/cases/new')}>新建用例</Button>}
        </Space>
      }
    >
      <div className="cases-workspace">
        <CaseModuleNav
          tree={model.moduleTree}
          checkedIds={model.checkedModuleIds}
          onCheck={model.onModuleCheck}
          noModule={Boolean(model.filters.no_module)}
          onNoModuleToggle={model.onNoModuleToggle}
          onManage={model.onOpenModuleManager}
          onCollapse={model.onNavCollapse}
          collapsed={model.navCollapsed}
        />

        <WorkspaceSection
          className="cases-list-section"
          title={<Space size={8}><span>用例列表</span>{model.activeScopeName && <span className="cases-scope-name">· {model.activeScopeName}</span>}</Space>}
          extra={
            <Space size={8}>
              {model.navCollapsed && (
                <Tooltip title="展开模块导航">
                  <Button icon={<MenuUnfoldOutlined />} aria-label="展开模块导航" onClick={() => model.toggleNav(false)} />
                </Tooltip>
              )}
              <Select className="cases-view-select" placeholder="筛选视图" allowClear popupMatchSelectWidth={false} value={model.viewId}
                options={model.views.map((view) => ({ value: view.id, label: view.name }))}
                onChange={(value) => {
                  model.setViewId(value);
                  if (!value) return;
                  const view = model.views.find((item) => item.id === value);
                  if (view) {
                    model.setFilters(view.filters || {});
                    model.setPage(1);
                  }
                }} />
              <Tooltip title="列设置">
                <Dropdown menu={columnMenu} trigger={['click']}>
                  <Button icon={<SettingOutlined />} aria-label="列设置" />
                </Dropdown>
              </Tooltip>
              <Tooltip title="刷新">
                <Button icon={<ReloadOutlined />} aria-label="刷新" onClick={() => model.reload()} />
              </Tooltip>
            </Space>
          }
        >
          <div className="cases-filterbar">
            <div className="cases-filter-primary">
              {primaryFilters}
              <Popover trigger="click" placement="bottomLeft" content={<div className="cases-advanced-popover">{advancedPanel}</div>}>
                <Button className={`cases-filter-more${model.advancedCount ? ' is-active' : ''}`} icon={<FilterOutlined />}>
                  筛选{model.advancedCount ? ` · ${model.advancedCount}` : ''}
                </Button>
              </Popover>
            </div>
            <div className="cases-filter-utilities">
              <Button icon={<SaveOutlined />} disabled={!model.viewId && !model.filterCount} onClick={() => { model.setViewName(model.views.find((item) => item.id === model.viewId)?.name || ''); model.setSaveViewOpen(true); }}>
                {model.viewId ? '更新视图' : '保存视图'}
              </Button>
              {model.viewId && (
                <DangerConfirm title="删除当前筛选视图？" description="删除后不影响用例数据。" onConfirm={model.onDeleteView}>
                  <Button danger>删除视图</Button>
                </DangerConfirm>
              )}
              <Button icon={<RedoOutlined />} disabled={!model.filterCount} onClick={model.clearFilters}>重置</Button>
            </div>
            {model.filterCount > 0 && (
              <div className="cases-filter-chips" aria-label="已选筛选条件">
                {model.selectedFilters.map(({ key, value }) => (
                  <button type="button" className="cases-filter-chip" key={`${key}-${value}`} onClick={() => model.removeFilter(key, SINGLE_VALUE_FILTERS.has(key) ? undefined : value)}>
                    <span className="cases-filter-chip-label">{FILTER_LABELS[key] || key}</span>
                    {model.filterDisplayValue(key, value)}
                    <CloseOutlined />
                  </button>
                ))}
                <button type="button" className="cases-filter-chip is-clear" onClick={model.clearFilters}>清除全部</button>
              </div>
            )}
          </div>

          {model.selected.length > 0 && (
            <div className="cases-batch-bar" role="region" aria-label="批量操作">
              <strong>已选 {model.selected.length} 项</strong>
              {/* 统一用默认尺寸控件：size="small" 的按钮 28px、Select 32px，混排会参差不齐 */}
              <Button icon={<PlusOutlined />} onClick={model.onAddToVersion}>加入版本</Button>
              <Button icon={<AuditOutlined />} onClick={() => void review.openReviewModal()}>发起评审</Button>
              <Select<string> className="cases-batch-status" placeholder="批量改状态" value={undefined}
                options={Object.entries(CASE_STATUS_MAP).map(([value, label]) => ({ value, label }))}
                onChange={(value) => void model.onBatchStatus(value)} />
              <Button icon={<CopyOutlined />} onClick={() => model.setTransferOpen(true)}>复制 / 移动</Button>
              <DangerConfirm title={`批量删除选中的 ${model.selected.length} 条用例？`} description="删除后进入回收站，可恢复；执行记录保留。" onConfirm={model.onBatchDelete}>
                <Button danger icon={<DeleteOutlined />}>批量删除</Button>
              </DangerConfirm>
              <Button type="link" onClick={() => model.setSelected([])}>取消选择</Button>
            </div>
          )}

          <div className="cases-table-shell" ref={model.tableShellRef}>
            <ResizableTable
              rowKey="id"
              size="middle"
              className="cases-table"
              loading={model.loading}
              dataSource={model.data}
              columns={columns}
              scroll={{ x: scrollX, y: model.tableScrollY }}
              rowSelection={model.canWrite ? { columnWidth: 44, selectedRowKeys: model.selected, onChange: (keys) => model.setSelected(keys as number[]) } : undefined}
              rowClassName={(record: any) => (model.selected.includes(record.id) ? 'case-row-selected' : record.status === 'draft' ? 'case-row-draft' : '')}
              pagination={{
                current: model.page,
                pageSize: model.pageSize,
                total: model.total,
                showSizeChanger: true,
                pageSizeOptions: [20, 50, 100, 200],
                showTotal: (count) => `共 ${count} 条`,
                onChange: (nextPage, nextPageSize) => {
                  model.setPage(nextPage);
                  if (nextPageSize !== model.pageSize) model.setPageSize(nextPageSize);
                },
              }}
              locale={{ emptyText }}
            />
          </div>
        </WorkspaceSection>
      </div>

      <CaseLibraryModals model={model} review={review} />
    </PageFrame>
  );
}
