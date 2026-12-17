/** 研发协作的编辑弹窗与发布门禁弹窗（表单/数值由工作区注入）。 */
import type { ReactNode } from 'react';
import { Button, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Spin, TreeSelect } from 'antd';
import { CheckCircleFilled, ExclamationCircleFilled } from '@ant-design/icons';

export type EditorTarget = { type: 'iteration' | 'task' | 'release'; record?: any };

/** 发布门禁检查项，key 与后端 blockers 一一对应。 */
export const GATE_ITEMS: Array<{ key: string; label: string; hint: string }> = [
  { key: 'p0_p1', label: 'P0/P1 缺陷全部闭环', hint: '开放状态的高优缺陷必须清零' },
  { key: 'overdue', label: '无逾期未修复缺陷', hint: '计划修复日期已过的开放缺陷' },
  { key: 'pending_verification', label: '待验证缺陷清零', hint: '已解决/待验证缺陷需回归闭环' },
  { key: 'blocked', label: '无被阻塞缺陷', hint: '被其他未闭环缺陷阻塞的缺陷需先解除阻塞' },
  { key: 'unexecuted', label: '关联版本用例执行完毕', hint: '版本内未执行用例需全部执行（未关联版本不检查）' },
];

export const ITERATION_STATUS: Record<string, { label: string; color: string }> = { planned: { label: '计划中', color: 'blue' }, active: { label: '进行中', color: 'processing' }, closed: { label: '已结束', color: 'default' } };
export const TASK_STATUS: Record<string, { label: string; color: string }> = { todo: { label: '待办', color: 'default' }, in_progress: { label: '进行中', color: 'processing' }, done: { label: '已完成', color: 'success' } };
export const TASK_TYPE_LABEL: Record<string, string> = { development: '开发', testing: '测试', design: '设计', docs: '文档', other: '其他' };

interface EditorProps {
  form: any;
  editor: EditorTarget | null;
  editorTitle: string;
  submitting: boolean;
  memberOptions: Array<{ value: number; label: string }>;
  iterations: any[];
  versions: any[];
  endpointOptions: Array<{ id: number; name: string }>;
  defectOptions: Array<{ value: number; label: string }>;
  requirementExtra: ReactNode;
  pointTreeData: any[];
  treeExpandedKeys: string[];
  pointSearching: boolean;
  onSearchDefects: (_value: string) => void;
  onSearchRequirementPoints: (_value: string) => void;
  onLoadPointData: (_node: any) => Promise<unknown>;
  onTreeExpand: (_keys: string[]) => void;
  onValuesChange: (_changed: Record<string, any>, _all: Record<string, any>) => void;
  onCancel: () => void;
  onSubmit: (_values: any) => void | Promise<void>;
}

export function CollaborationEditorModal({
  form,
  editor,
  editorTitle,
  submitting,
  memberOptions,
  iterations,
  versions,
  endpointOptions,
  defectOptions,
  requirementExtra,
  pointTreeData,
  treeExpandedKeys,
  pointSearching,
  onSearchDefects,
  onSearchRequirementPoints,
  onLoadPointData,
  onTreeExpand,
  onValuesChange,
  onCancel,
  onSubmit,
}: EditorProps) {
  return (
    <Modal title={editorTitle} open={!!editor} confirmLoading={submitting} onCancel={onCancel} onOk={() => form.submit()} okText={editor?.record ? '保存' : '创建'}>
      <Form form={form} layout="vertical" onFinish={onSubmit} onValuesChange={onValuesChange} style={{ marginTop: 12 }}>
        {editor?.type !== 'task' && <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}><Input placeholder="如：2026 Q1 迭代 / v1.4.0 发布" /></Form.Item>}
        {editor?.type === 'iteration' && <>
          <Form.Item name="status" label="状态"><Select options={Object.entries(ITERATION_STATUS).map(([value, meta]) => ({ value, label: meta.label }))} /></Form.Item>
          <div className="collab-form-row">
            <Form.Item name="start_date" label="开始日期"><DatePicker style={{ width: '100%' }} /></Form.Item>
            <Form.Item name="end_date" label="结束日期"><DatePicker style={{ width: '100%' }} /></Form.Item>
          </div>
          <Form.Item name="owner_user_id" label="负责人"><Select allowClear showSearch optionFilterProp="label" options={memberOptions} placeholder="选择负责人" /></Form.Item>
        </>}
        {editor?.type === 'task' && <>
          <Form.Item name="title" label="任务标题" rules={[{ required: true, message: '请输入任务标题' }]}><Input placeholder="一句话描述要完成的工作" /></Form.Item>
          <div className="collab-form-row">
            <Form.Item name="iteration_id" label="所属迭代"><Select allowClear options={iterations.map((item) => ({ value: item.id, label: item.name }))} placeholder="选择迭代" /></Form.Item>
            <Form.Item name="task_type" label="任务类型"><Select options={Object.entries(TASK_TYPE_LABEL).map(([value, label]) => ({ value, label }))} /></Form.Item>
          </div>
          <div className="collab-form-row">
            <Form.Item name="priority" label="优先级"><Select options={['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }))} /></Form.Item>
            <Form.Item name="status" label="状态"><Select options={Object.entries(TASK_STATUS).map(([value, meta]) => ({ value, label: meta.label }))} /></Form.Item>
          </div>
          <div className="collab-form-row">
            <Form.Item name="assignee_user_id" label="负责人"><Select allowClear showSearch optionFilterProp="label" options={memberOptions} placeholder="选择负责人" /></Form.Item>
            <Form.Item name="endpoint_id" label="适用端"><Select allowClear placeholder="选择适用端" options={endpointOptions.map((item) => ({ value: item.id, label: item.name }))} /></Form.Item>
          </div>
          <div className="collab-form-row">
            <Form.Item name="estimate_hours" label="预估工时（小时）"><InputNumber min={0} precision={1} style={{ width: '100%' }} /></Form.Item>
            <Form.Item name="defect_id" label="关联缺陷">
              <Select allowClear showSearch filterOption={false} options={defectOptions} onSearch={onSearchDefects} placeholder="搜索缺陷" />
            </Form.Item>
          </div>
          <Form.Item name="requirement_point_id" label="关联需求点" extra={requirementExtra}>
            <TreeSelect
              allowClear showSearch
              placeholder="按「文档 › 分类」逐级展开，或输入关键字搜索需求点"
              treeData={pointTreeData}
              loadData={onLoadPointData}
              treeNodeLabelProp="path"
              treeNodeFilterProp="path"
              filterTreeNode={false}
              treeExpandedKeys={treeExpandedKeys}
              onTreeExpand={(keys) => onTreeExpand(keys.map(String))}
              onSearch={onSearchRequirementPoints}
              notFoundContent={pointSearching ? '搜索中…' : '没有匹配的需求点'}
              popupMatchSelectWidth={520}
              dropdownStyle={{ maxHeight: 420 }}
            />
          </Form.Item>
        </>}
        {editor?.type === 'release' && <>
          <Form.Item name="version_id" label="关联版本" rules={[{ required: true, message: '请选择要发布的版本' }]}><Select options={versions.map((item) => ({ value: item.id, label: item.name }))} placeholder="选择版本（门禁将检查该版本的用例执行）" /></Form.Item>
          <Form.Item name="rollback_plan" label="回滚说明"><Input.TextArea rows={3} placeholder="发布异常时的回滚方案" /></Form.Item>
        </>}
      </Form>
    </Modal>
  );
}

interface GateProps {
  release: any | null;
  snapshot: any | null;
  blockers: Record<string, number> | null;
  loading: boolean;
  approving: boolean;
  allPass: boolean;
  onClose: () => void;
  onApprove: () => void;
}

export function CollaborationGateModal({
  release,
  snapshot,
  blockers,
  loading,
  approving,
  allPass,
  onClose,
  onApprove,
}: GateProps) {
  return (
    <Modal
      title={release ? `发布门禁 · ${release.name}` : '发布门禁'}
      open={!!release}
      onCancel={onClose}
      width={520}
      footer={snapshot ? <Button onClick={onClose}>关闭</Button> : <Space><Button onClick={onClose}>取消</Button><Button type="primary" loading={approving} disabled={loading || !allPass} onClick={onApprove}>确认发布</Button></Space>}
    >
      {loading ? <div className="collab-gate-loading"><Spin /></div> : <>
        <div className="collab-gate-hint">{snapshot ? `已于 ${String(snapshot.approved_at || '').slice(0, 16)} 由 ${release?.approver_name || '—'} 确认发布，以下为当时的门禁数值。` : '以下四项全部通过后才能确认发布；未关联版本的发布计划不检查用例执行项。'}</div>
        {GATE_ITEMS.map((item) => {
          const value = Number((snapshot || blockers || {})[item.key] || 0);
          const pass = value === 0;
          return (
            <div key={item.key} className={`collab-gate-item ${pass ? 'is-pass' : 'is-block'}`}>
              {pass ? <CheckCircleFilled /> : <ExclamationCircleFilled />}
              <div className="collab-gate-main">
                <strong>{item.label}</strong>
                <span className="muted">{item.hint}</span>
              </div>
              <span className={pass ? 'collab-gate-value' : 'collab-gate-value is-block'}>{pass ? '通过' : `阻塞 ${value}`}</span>
            </div>
          );
        })}
      </>}
    </Modal>
  );
}
