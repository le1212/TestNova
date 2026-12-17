/** 工作台待办的行内流转：复用缺陷详情的 /defects/meta 与 /defects/:id/transitions，不改后端写契约。 */
import { useEffect, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Select, message } from 'antd';
import { readDefectMeta, transitionDefect } from '../../entities/defect';
import { errorText } from '../../shared/lib/errorText';
import { RESOLUTION_LABEL, STATUS_LABEL, FAST_CLOSE_RESOLUTION_TYPES } from '../../entities/defect';
import type { WorkspaceDefect } from './types';

interface TransitionMeta {
  status_flow: Record<string, string[]>;
  resolution_types: string[];
  users: Array<{ id: number; display_name?: string; username?: string }>;
  versions: Array<{ id: number; name: string }>;
}

const NOTE_LABEL: Record<string, string> = {
  acknowledged: '确认结论', in_progress: '处理说明', deferred: '延期原因',
  resolved: '修复说明', pending_verification: '验证结果', reopened: '重新打开原因',
  closed: '验证结论',
};

interface Props {
  defect: WorkspaceDefect | null;
  projectId: number | null;
  onClose: () => void;
  onDone: () => void | Promise<void>;
}

export function QuickTransitionModal({ defect, projectId, onClose, onDone }: Props) {
  const [form] = Form.useForm();
  const [meta, setMeta] = useState<TransitionMeta>({ status_flow: {}, resolution_types: [], users: [], versions: [] });
  const [target, setTarget] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!defect) return;
    let alive = true;
    setTarget('');
    setError('');
    form.resetFields();
    readDefectMeta(projectId)
      .then(({ data }) => { if (alive) setMeta(data); })
      .catch(() => { if (alive) setError('流转选项加载失败，请关闭后重试'); });
    return () => { alive = false; };
  }, [defect?.id, projectId, form]);

  const options = defect ? (meta.status_flow[defect.status] || []).map((status) => ({ value: status, label: STATUS_LABEL[status] || status })) : [];
  const fastClose = target === 'closed' && !!defect && ['new', 'pending_confirmation', 'acknowledged'].includes(defect.status);
  const noteLabel = fastClose ? '判定依据' : NOTE_LABEL[target] || '流转说明';
  const needsNote = Boolean(target) && (target !== 'closed' || fastClose);
  const needsVerificationNote = target === 'closed' && !fastClose;
  const needsResolution = target === 'resolved' || fastClose;
  const needsVerifier = target === 'resolved';
  const needsAssignee = target === 'acknowledged' || target === 'in_progress' || target === 'deferred' || target === 'reopened';
  const userOptions = meta.users.map((user) => ({ value: user.id, label: user.display_name || user.username || String(user.id) }));
  const resolutionOptions = meta.resolution_types
    .filter((value) => !fastClose || FAST_CLOSE_RESOLUTION_TYPES.includes(value))
    .map((value) => ({ value, label: RESOLUTION_LABEL[value] || value }));
  const versionOptions = meta.versions.map((version) => ({ value: version.id, label: version.name }));

  const close = () => {
    if (submitting) return;
    onClose();
  };

  const submit = async () => {
    if (!defect || !target) return;
    try {
      const values = await form.validateFields();
      setSubmitting(true);
      setError('');
      const noteValue = values.transition_note?.trim();
      const payload: Record<string, unknown> = {
        status: target,
        expected_updated_at: defect.updated_at,
        input: { ...values },
      };
      if (noteValue) payload.transition_note = noteValue;
      if (values.verification_note?.trim()) payload.verification_note = values.verification_note.trim();
      if (values.resolution_type) payload.resolution_type = values.resolution_type;
      if (values.verifier_user_id) payload.verifier_user_id = values.verifier_user_id;
      if (values.assignee_user_id) payload.assignee_user_id = values.assignee_user_id;
      if (values.fixed_in_version_id) payload.fixed_in_version_id = values.fixed_in_version_id;
      if (values.target_fix_date) payload.target_fix_date = values.target_fix_date;
      await transitionDefect(defect.id, payload);
      message.success(`已流转为${STATUS_LABEL[target] || target}`);
      await onDone();
      onClose();
    } catch (err: any) {
      setError(errorText(err, '流转失败，请检查填写内容'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={defect ? `快速流转 · ${defect.defect_no}` : '快速流转'}
      open={!!defect}
      onCancel={close}
      onOk={() => void submit()}
      okText="确认流转"
      okButtonProps={{ disabled: !target || options.length === 0 || submitting, loading: submitting }}
      cancelButtonProps={{ disabled: submitting }}
      destroyOnClose
      maskClosable={!submitting}
    >
      {defect && (
        <div className="ws-transition-target" title={defect.title}>{defect.title}</div>
      )}
      {options.length === 0 && !error && (
        <Alert type="info" showIcon message="当前状态没有可执行的流转，或你不是当前节点负责人。可在缺陷详情页查看完整流程。" />
      )}
      {error && <Alert type="error" showIcon message={error} className="ws-transition-error" />}
      <Form form={form} layout="vertical" disabled={submitting || !target}>
        <Form.Item label="目标状态">
          <Select
            value={target || undefined}
            options={options}
            onChange={(value) => {
              setTarget(value);
              setError('');
              form.resetFields();
            }}
          />
        </Form.Item>
        {needsNote && (
          <Form.Item name="transition_note" label={noteLabel} rules={[{ required: true, whitespace: true, message: `请填写${noteLabel}` }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
        )}
        {needsVerificationNote && (
          <Form.Item name="verification_note" label="验证结论" rules={[{ required: true, whitespace: true, message: '请填写验证结论' }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
        )}
        {needsResolution && (
          <Form.Item name="resolution_type" label="解决类型 / 判定依据类型" rules={[{ required: true, message: '请选择解决类型' }]}>
            <Select options={resolutionOptions} />
          </Form.Item>
        )}
        {target === 'resolved' && versionOptions.length > 0 && (
          <Form.Item name="fixed_in_version_id" label="修复版本" rules={[{ required: true, message: '请选择修复版本' }]}>
            <Select options={versionOptions} />
          </Form.Item>
        )}
        {needsVerifier && (
          <Form.Item name="verifier_user_id" label="验证人" rules={[{ required: true, message: '请选择验证人' }]} extra="不能选择自己作为验证人">
            <Select showSearch optionFilterProp="label" options={userOptions} />
          </Form.Item>
        )}
        {needsAssignee && (
          <Form.Item name="assignee_user_id" label="处理人" rules={[{ required: true, message: '请选择处理人' }]}>
            <Select showSearch optionFilterProp="label" options={userOptions} />
          </Form.Item>
        )}
        {target === 'deferred' && (
          <Form.Item name="target_fix_date" label="计划修复日期" rules={[{ required: true, message: '请选择计划修复日期' }]}>
            <Input type="date" />
          </Form.Item>
        )}
      </Form>
      <div className="ws-transition-footnote">
        <Button type="link" size="small" onClick={() => { if (defect) window.open(`/defects/${defect.id}`, '_blank'); }}>打开缺陷详情</Button>
        <span>复杂流转（重复关联、附件等）请在详情页完成</span>
      </div>
    </Modal>
  );
}
