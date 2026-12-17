/** 用例库弹窗与抽屉：保存视图、加入版本、发起评审、导入/转移、模块管理、查重、回收站与 AI 解析。 */
import { Button, Divider, Empty, Form, Input, Modal, Select, Space, Tag, Tree } from 'antd';
import { DeleteOutlined, UndoOutlined } from '@ant-design/icons';
import { ResizableTable, DangerConfirm } from '../../../shared/ui';

import { ImportWizard } from '../../import-wizard';
import { CaseTransferModal } from '../../../features/case-transfer';
import { AiCaseParseDrawer } from '../../../features/ai';
import DupCaseDetail from './DupCaseDetail';
import { PriorityTag, modulePathOf } from '../config/caseLibrary';
import { ROLE_QUICK_LABELS } from '../model/useCaseReview';
import type { CaseReviewModel } from '../model/useCaseReview';
import type { CaseLibraryModel } from '../model/useCaseLibrary';

export default function CaseLibraryModals({ model, review }: { model: CaseLibraryModel; review: CaseReviewModel }) {
  const renderSimilarTable = (groups: any[]) => (
    <ResizableTable
      size="small"
      rowKey={(group: any) => group.cases.map((item: any) => item.id).join('-')}
      loading={model.dupLoading}
      dataSource={groups}
      pagination={false}
      expandable={{
        expandedRowRender: (group: any) => (
          <DupCaseDetail cases={group.cases} deletingIds={model.dupDeleting} onDelete={(id) => model.dupRemove([id])} />
        ),
      }}
      columns={[
        {
          title: '相似用例（保留首条，其余为疑似重复）',
          ellipsis: true,
          render: (_: any, group: any) => group.cases[0]?.title,
        },
        {
          title: '相似度', width: 90,
          render: (_: any, group: any) => `${Math.round(group.similarity * 100)}%`,
        },
        { title: '数量', dataIndex: 'count', width: 70 },
        {
          title: '操作', width: 200,
          render: (_: any, group: any) => (
            <DangerConfirm title={`保留最新一条，删除其余 ${group.count - 1} 条相似用例？`} onConfirm={() => model.dupRemove(group.cases.slice(1).map((item: any) => item.id))}>
              <Button size="small" danger loading={model.dupDeleting.some((id) => group.cases.slice(1).some((item: any) => item.id === id))}>
                保留最新，删其余 {group.count - 1} 条
              </Button>
            </DangerConfirm>
          ),
        },
      ]}
    />
  );

  return (
    <>
      <Modal title="保存筛选视图" open={model.saveViewOpen} okText={model.viewId ? '更新视图' : '保存视图'} onOk={model.onSaveView} onCancel={() => model.setSaveViewOpen(false)} width={420} destroyOnHidden>
        <Input autoFocus placeholder="如：回归 P0+P1" value={model.viewName} onChange={(event) => model.setViewName(event.target.value)} onPressEnter={model.onSaveView} />
      </Modal>

      <Modal
        title={`加入版本（已选 ${model.selected.length} 条）`}
        open={model.versionPickerOpen}
        okText="加入版本"
        confirmLoading={model.addingVersion}
        okButtonProps={{ disabled: !model.versionTarget }}
        onOk={model.confirmAddToVersion}
        onCancel={() => model.setVersionPickerOpen(false)}
        width={440}
        destroyOnHidden
      >
        <Select
          style={{ width: '100%' }}
          placeholder="选择目标版本"
          value={model.versionTarget}
          onChange={model.setVersionTarget}
          options={model.versionOptions.map((item) => ({ value: item.id, label: `${item.name}${item.status === 'archived' ? '（已归档）' : ''}` }))}
        />
        <p className="muted" style={{ marginBottom: 0, fontSize: 12 }}>用例会补入该版本；已存在的用例不会重复添加。</p>
      </Modal>

      <Modal
        title={`发起评审（已选 ${model.selected.length} 条）`}
        open={review.reviewModalOpen}
        okText="发起评审"
        confirmLoading={review.creatingReview}
        onOk={() => void review.confirmCreateReview()}
        onCancel={() => review.setReviewModalOpen(false)}
        width={480}
        destroyOnHidden
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Input placeholder="评审名称，如：订单模块第一轮评审" value={review.reviewName} onChange={(event) => review.setReviewName(event.target.value)} />
          {review.reviewerQuickRoles.length > 0 && (
            <Space size={4} wrap>
              <span className="muted" style={{ fontSize: 12 }}>按角色快选：</span>
              {review.reviewerQuickRoles.map((roleCode) => {
                const members = review.reviewerOptions.filter((option) => (option.role_codes || '').split(',').includes(roleCode)).map((option) => option.value);
                const allSelected = members.length > 0 && members.every((id) => review.reviewerIds.includes(id));
                return (
                  <Tag.CheckableTag key={roleCode} checked={allSelected} onChange={() => review.toggleReviewerRole(roleCode)}>
                    {ROLE_QUICK_LABELS[roleCode]}
                  </Tag.CheckableTag>
                );
              })}
            </Space>
          )}
          <Select
            mode="multiple"
            placeholder="选择评审人（可多选）"
            value={review.reviewerIds}
            onChange={review.setReviewerIds}
            options={review.reviewerOptions}
            optionFilterProp="label"
            style={{ width: '100%' }}
          />
          <p className="muted" style={{ marginBottom: 0, fontSize: 12 }}>评审人将收到站内通知；评审通过且用例为草稿时自动置为「已评审」。</p>
        </Space>
      </Modal>

      <ImportWizard projectId={model.projectId || 0} open={model.importOpen} onClose={() => model.setImportOpen(false)} onDone={() => { model.reload(1, model.pageSize); model.setPage(1); }} />

      <CaseTransferModal caseIds={model.selected} sourceProjectId={model.projectId || 0} open={model.transferOpen} onClose={() => model.setTransferOpen(false)} onDone={() => { model.setSelected([]); model.reload(); }} />

      <Modal title="模块管理" open={model.moduleOpen} onCancel={() => model.setModuleOpen(false)} footer={null} width={760} destroyOnHidden>
        <div className="cases-module-manager">
          <div className="cases-module-manager-tree">
            <Tree
              showLine
              treeData={model.moduleTree}
              selectedKeys={model.selectedModule ? [model.selectedModule] : []}
              onSelect={(keys) => model.setSelectedModule((keys[0] as number) ?? null)}
              defaultExpandAll
            />
          </div>
          <div className="cases-module-manager-form">
            <Form form={model.moduleForm} layout="vertical">
              {model.selectedModule == null ? (
                <>
                  <Form.Item name="name" label="新增顶级模块" rules={[{ required: true, message: '请输入模块名称' }]}>
                    <Input placeholder="模块名称，如：登录管理" onPressEnter={() => { const value = model.moduleForm.getFieldValue('name'); const code = model.moduleForm.getFieldValue('code'); if (value?.trim()) model.createModule(value.trim(), null, code); }} />
                  </Form.Item>
                  <Form.Item name="code" label="模块英文编码"><Input placeholder="如：LOGIN" /></Form.Item>
                </>
              ) : (
                <>
                  <div className="muted cases-module-manager-current">
                    选中模块：{model.modules.find((module) => module.id === model.selectedModule)?.name}（{model.modules.find((module) => module.id === model.selectedModule)?.code || '自动生成'}）
                  </div>
                  <Form.Item name="name" label="在该模块下新建子模块">
                    <Input placeholder="子模块名称" onPressEnter={() => { const value = model.moduleForm.getFieldValue('name'); const code = model.moduleForm.getFieldValue('code'); if (value?.trim()) model.createModule(value.trim(), model.selectedModule, code); }} />
                  </Form.Item>
                  <Form.Item name="code" label="子模块英文编码"><Input placeholder="如：LOGIN" /></Form.Item>
                  <Form.Item name="rename" label="重命名该模块">
                    <Input placeholder="新名称" onPressEnter={() => { const value = model.moduleForm.getFieldValue('rename'); const code = model.moduleForm.getFieldValue('rename_code'); if (value?.trim()) model.renameModule(model.selectedModule!, value.trim(), code); }} />
                  </Form.Item>
                  <Form.Item name="rename_code" label="重命名后的英文编码"><Input placeholder="如：LOGIN" /></Form.Item>
                  <Space wrap>
                    <Button size="small" type="primary" onClick={() => { const value = model.moduleForm.getFieldValue('name'); const code = model.moduleForm.getFieldValue('code'); if (value?.trim()) model.createModule(value.trim(), model.selectedModule, code); }}>新建子模块</Button>
                    <Button size="small" onClick={() => { const value = model.moduleForm.getFieldValue('rename'); const code = model.moduleForm.getFieldValue('rename_code'); if (value?.trim()) model.renameModule(model.selectedModule!, value.trim(), code); }}>重命名</Button>
                    <DangerConfirm title="删除该模块？" description="关联用例将转为未分类。" onConfirm={() => model.deleteModule(model.selectedModule!)}>
                      <Button size="small" danger>删除模块</Button>
                    </DangerConfirm>
                  </Space>
                </>
              )}
            </Form>
          </div>
        </div>
        <div className="muted cases-module-manager-hint">
          删除模块后其下用例自动转为「未分类」，子模块一并删除。
        </div>
      </Modal>

      <Modal
        title={`查重结果：${model.dupData.groups.length + model.identicalGroups.length} 组确认重复、${model.reviewGroups.length} 组待甄别`}
        open={model.dupOpen}
        onCancel={() => model.setDupOpen(false)}
        footer={
          <Space>
            <Button onClick={() => model.setDupOpen(false)}>关闭</Button>
            <Button loading={model.dupLoading} onClick={model.loadDuplicates}>刷新</Button>
            {model.certainRedundant > 0 && (
              <DangerConfirm title={`确认一键保留最新，删除 ${model.certainRedundant} 条确认冗余？（不含待甄别的高度相似组）`} onConfirm={model.dupKeepNewestAll}>
                <Button type="primary" danger loading={model.dupDeleting.length > 0}>一键保留最新（删除 {model.certainRedundant} 条确认冗余）</Button>
              </DangerConfirm>
            )}
          </Space>
        }
        width={860}
      >
        {!model.dupData.groups.length && !model.similarGroups.length ? (
          <Empty description={model.dupLoading ? '查重中…' : '未发现重复用例'} style={{ padding: 40 }} />
        ) : (
          <div>
            {model.dupData.groups.length > 0 && (
              <>
                <Divider orientation="left" plain style={{ margin: '0 0 8px' }}>
                  同名重复（{model.dupData.groups.length} 组）
                </Divider>
                <ResizableTable
                  size="small"
                  rowKey="title"
                  loading={model.dupLoading}
                  dataSource={model.dupData.groups}
                  pagination={false}
                  expandable={{
                    expandedRowRender: (group: any) => (
                      <DupCaseDetail cases={group.cases} deletingIds={model.dupDeleting} onDelete={(id) => model.dupRemove([id])} />
                    ),
                  }}
                  columns={[
                    { title: '重复标题', dataIndex: 'title', ellipsis: true },
                    { title: '重复数量', dataIndex: 'count', width: 90 },
                    {
                      title: '操作', width: 200,
                      render: (_: any, group: any) => (
                        <DangerConfirm title={`保留最新一条，删除其余 ${group.count - 1} 条重复用例？`} onConfirm={() => model.dupRemove(group.cases.slice(1).map((item: any) => item.id))}>
                          <Button size="small" danger loading={model.dupDeleting.some((id) => group.cases.slice(1).some((item: any) => item.id === id))}>
                            保留最新，删其余 {group.count - 1} 条
                          </Button>
                        </DangerConfirm>
                      ),
                    },
                  ]}
                />
              </>
            )}
            {model.identicalGroups.length > 0 && (
              <>
                <Divider orientation="left" plain style={{ margin: '16px 0 8px' }}>
                  完全重复（内容 100% 相同，{model.identicalGroups.length} 组）
                </Divider>
                {renderSimilarTable(model.identicalGroups)}
              </>
            )}
            {model.reviewGroups.length > 0 && (
              <>
                <Divider orientation="left" plain style={{ margin: '16px 0 8px' }}>
                  高度相似（需人工甄别，{model.reviewGroups.length} 组）
                </Divider>
                {renderSimilarTable(model.reviewGroups)}
              </>
            )}
          </div>
        )}
      </Modal>

      <Modal
        title={`回收站（${model.trashList.length}）`}
        className="cases-trash-modal"
        open={model.trashOpen}
        onCancel={() => model.setTrashOpen(false)}
        footer={model.canWrite && model.trashList.length ? (
          <DangerConfirm title="清空回收站？" description={`将彻底删除全部 ${model.trashList.length} 条用例及其执行记录，不可恢复。`} onConfirm={() => void model.onClearTrash()}>
            <Button danger icon={<DeleteOutlined />}>清空回收站</Button>
          </DangerConfirm>
        ) : null}
        width={820}
      >
        <ResizableTable
          size="small"
          rowKey="id"
          loading={model.trashLoading}
          dataSource={model.trashList}
          pagination={false}
          locale={{ emptyText: <Empty description="回收站为空" style={{ padding: 24 }} /> }}
          columns={[
            { title: '标题', dataIndex: 'title', ellipsis: true, render: (value: string) => <span className="muted">{value}</span> },
            { title: '编号', dataIndex: 'external_id', width: 180, ellipsis: true, render: (value: string, row: any) => <span className="case-no">{value || `CASE-${String(row.id).padStart(6, '0')}`}</span> },
            {
              title: '模块', dataIndex: 'module1_name', width: 140, ellipsis: true,
              render: (_: string, row: any) => modulePathOf(row) || '—',
            },
            { title: '优先级', dataIndex: 'priority', width: 80, render: (value: string) => <PriorityTag value={value} /> },
            { title: '删除时间', dataIndex: 'deleted_at', width: 130, render: (value: string) => <span className="case-time">{value?.slice(0, 16)}</span> },
            {
              title: '操作', width: 150,
              render: (_: any, row: any) => (
                <Space size={4}>
                  <Button size="small" icon={<UndoOutlined />} onClick={() => model.onRestore(row.id)}>恢复</Button>
                  {model.canWrite && (
                    <DangerConfirm title="彻底删除用例？" description="彻底删除后不可恢复，执行记录将级联删除。" onConfirm={() => model.onPermanentDelete(row.id)}>
                      <Button size="small" danger type="text">彻底删除</Button>
                    </DangerConfirm>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Modal>

      {model.projectId && <AiCaseParseDrawer open={model.aiOpen} projectId={model.projectId} onClose={() => model.setAiOpen(false)} getPageContext={() => ({ page: 'cases', filters: model.filters, selected_ids: model.selected, view_id: model.viewId })} />}
    </>
  );
}
