/** 缺陷状态流转弹层：按目标状态收集负责人/解决类型/节点说明，快速关闭走判定分支。 */
import { Form, Input, Modal, Select } from 'antd';
import { FAST_CLOSE_RESOLUTION_TYPES, FAST_CLOSE_STATUSES, RESOLUTION_LABEL, STATUS_LABEL } from '../../../entities/defect';

interface Props {
  target: string | null;
  form: any;
  userOptions: Array<{ value: number; label: string }>;
  versionOptions: Array<{ value: number; label: string }>;
  duplicateOptions: Array<{ value: number; label: string }>;
  resolutionTypes: string[];
  loading: boolean;
  defectStatus: string;
  currentNodeAssigneeId: number;
  currentUserId: number;
  isAdmin: boolean;
  onCancel: () => void;
  onOk: () => void;
}

export default function TransitionModal({
  target,
  form,
  userOptions,
  versionOptions,
  duplicateOptions,
  resolutionTypes,
  loading,
  defectStatus,
  currentNodeAssigneeId,
  currentUserId,
  isAdmin,
  onCancel,
  onOk,
}: Props) {
  const selectedResolutionType = Form.useWatch('resolution_type', form);
  const needsOwner = target && target !== 'closed';
  const fastClose = target === 'closed' && FAST_CLOSE_STATUSES.includes(defectStatus);
  const needsNote = ['pending_confirmation', 'acknowledged', 'in_progress', 'deferred', 'resolved', 'pending_verification', 'reopened'].includes(target || '') || fastClose;
  const noteLabel = target === 'pending_confirmation' ? '确认说明' : target === 'acknowledged' ? '确认结论' : target === 'in_progress' ? '处理说明' : target === 'deferred' ? '延期原因' : target === 'resolved' ? '修复说明' : target === 'pending_verification' ? '验证结果' : target === 'closed' ? '判定依据' : '重新打开原因';

  return (
    <Modal title={`流转到${target ? STATUS_LABEL[target] : ''}`} open={!!target} onCancel={onCancel} onOk={onOk} okButtonProps={{ loading }} okText="确认流转">
      <Form form={form} layout="vertical">
        {needsOwner && <Form.Item name={target === 'resolved' ? 'verifier_user_id' : 'assignee_user_id'} label={target === 'resolved' ? '验证人' : '负责人'} rules={[{ required: true, message: '请选择负责人' }]}><Select showSearch optionFilterProp="label" options={userOptions} /></Form.Item>}
        {target === 'resolved' && <><Form.Item name="resolution_type" label="解决类型" rules={[{ required: true, message: '请选择解决类型' }]}><Select options={resolutionTypes.map((value) => ({ value, label: RESOLUTION_LABEL[value] || value }))} /></Form.Item><Form.Item name="fixed_in_version_id" label="修复版本"><Select allowClear options={versionOptions} /></Form.Item>{selectedResolutionType === 'duplicate' && <Form.Item name="duplicate_of_defect_id" label="主缺陷" rules={[{ required: true, message: '请选择主缺陷' }]}><Select showSearch optionFilterProp="label" options={duplicateOptions} placeholder="如：同一问题的重复缺陷单" /></Form.Item>}</>}
        {fastClose && <Form.Item name="resolution_type" label="解决类型" rules={[{ required: true, message: '请选择解决类型' }]}><Select options={FAST_CLOSE_RESOLUTION_TYPES.map((value) => ({ value, label: RESOLUTION_LABEL[value] }))} placeholder="判定该缺陷无需修复" /></Form.Item>}
        {fastClose && selectedResolutionType === 'duplicate' && <Form.Item name="duplicate_of_defect_id" label="主缺陷" rules={[{ required: true, message: '请选择主缺陷' }]}><Select showSearch optionFilterProp="label" options={duplicateOptions} placeholder="如：同一问题的重复缺陷单" /></Form.Item>}
        {needsNote && <Form.Item name="transition_note" label={noteLabel} rules={[{ required: true, whitespace: true, message: '请填写节点输入' }]}><Input.TextArea rows={4} /></Form.Item>}
        {target === 'deferred' && <Form.Item name="target_fix_date" label="计划修复日期" rules={[{ required: true, message: '请填写计划修复日期' }]} extra="延期期间解决耗时暂停统计，逾期未恢复将标记逾期"><Input type="date" /></Form.Item>}
        {target === 'closed' && !fastClose && <Form.Item name="verification_note" label="验证结论" rules={[{ required: true, whitespace: true, message: '请填写验证结论' }]}><Input.TextArea rows={4} /></Form.Item>}
        {isAdmin && currentNodeAssigneeId !== currentUserId && <Form.Item name="delegate_reason" label="代办原因" extra="管理员代负责人操作时留痕，将记入流程轨迹"><Input.TextArea rows={2} /></Form.Item>}
      </Form>
    </Modal>
  );
}
