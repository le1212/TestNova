/** 版本新建/编辑弹窗（表单实例由页面持有）。 */
import { DatePicker, Form, Input, Modal } from 'antd';
import type { FormInstance } from 'antd';

interface Props {
  editor: { mode: 'create' | 'edit' } | null;
  form: FormInstance;
  onCancel: () => void;
  onSubmit: (_values: any) => void;
}

export function VersionEditorModal({ editor, form, onCancel, onSubmit }: Props) {
  return (
    <Modal
      title={editor?.mode === 'edit' ? '编辑版本信息' : '新建版本'}
      open={Boolean(editor)}
      onCancel={onCancel}
      onOk={() => form.submit()}
      destroyOnHidden
      forceRender
      okText={editor?.mode === 'edit' ? '保存' : '创建'}
    >
      <Form form={form} layout="vertical" onFinish={onSubmit} style={{ marginTop: 16 }}>
        <Form.Item name="name" label="版本名称" rules={[{ required: true, message: '请输入版本名称' }]}>
          <Input placeholder="如：V1.4.0 服务团队专项测试" />
        </Form.Item>
        <Form.Item name="code" label="版本标识"><Input placeholder="如：V1.4.0" /></Form.Item>
        <Form.Item name="owner" label="负责人"><Input /></Form.Item>
        <Form.Item name="plan_start" label="测试窗口">
          <DatePicker.RangePicker style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item name="description" label="版本说明"><Input.TextArea rows={3} /></Form.Item>
      </Form>
    </Modal>
  );
}
