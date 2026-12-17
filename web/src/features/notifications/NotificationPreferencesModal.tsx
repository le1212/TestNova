/** 通知偏好弹窗：实时弹窗开关 + 免打扰类型/项目，仅影响站内通知，不改变项目群机器人配置。 */
import { useEffect, useState } from 'react';
import { Alert, App as AntApp, Form, Modal, Select, Switch } from 'antd';
import { readNotificationPreferences, saveNotificationPreferences } from './api/preferences';
import { errorText } from '../../shared/lib/errorText';
import { useStore } from '../../entities/session';
import { NOTIFICATION_TYPE_GROUPS } from './meta';

export default function NotificationPreferencesModal({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { message } = AntApp.useApp();
  const projects = useStore((state) => state.projects);
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError('');
    form.resetFields();
    readNotificationPreferences()
      .then(({ data }) => {
        form.setFieldsValue({
          toast_enabled: data.toast_enabled !== false,
          muted_types: data.muted_types || [],
          muted_project_ids: data.muted_project_ids || [],
        });
      })
      .catch(() => setError('通知偏好加载失败，请稍后重试'))
      .finally(() => setLoading(false));
  }, [open, form]);

  const submit = async () => {
    try {
      const values = await form.validateFields();
      setSaving(true);
      setError('');
      await saveNotificationPreferences({
        toast_enabled: Boolean(values.toast_enabled),
        muted_types: values.muted_types || [],
        muted_project_ids: values.muted_project_ids || [],
      });
      message.success('通知偏好已保存');
      onSaved();
      onClose();
    } catch (saveError: any) {
      if (saveError?.errorFields) return;
      setError(errorText(saveError, '通知偏好保存失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="通知偏好"
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      destroyOnHidden
      width={560}
    >
      <Form form={form} layout="vertical" disabled={loading}>
        <Form.Item
          name="toast_enabled"
          label="右下角实时弹窗"
          valuePropName="checked"
          extra="关闭后未读角标仍会更新"
        >
          <Switch />
        </Form.Item>
        <Form.Item
          name="muted_types"
          label="免打扰类型"
        >
          <Select
            mode="multiple"
            allowClear
            maxTagCount="responsive"
            placeholder="选择不需要的通知类型"
            options={NOTIFICATION_TYPE_GROUPS}
          />
        </Form.Item>
        <Form.Item
          name="muted_project_ids"
          label="免打扰项目"
          extra="系统级通知不受影响；项目群机器人推送仍由项目管理员配置"
        >
          <Select
            mode="multiple"
            allowClear
            maxTagCount="responsive"
            placeholder="选择不需要提醒的项目"
            options={(projects || []).map((project) => ({ value: project.id, label: project.name }))}
          />
        </Form.Item>
        {error && <Alert type="error" showIcon message={error} />}
      </Form>
    </Modal>
  );
}
