/** Mock 场景弹窗与响应规则编辑器（从 MockRuleDrawer 拆出，仅展示与表单绑定）。 */
import { Button, Drawer, Form, Input, InputNumber, Modal, Select, Space } from 'antd';
import type { FormInstance } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { BODY_TYPE_OPTIONS, OPERATOR_OPTIONS, SOURCE_OPTIONS } from '../config/mockOptions';

interface ScenarioModalProps {
  open: boolean;
  editing: boolean;
  form: FormInstance;
  saving: boolean;
  onClose: () => void;
  onSave: () => void;
}

export function MockScenarioModal({ open, editing, form, saving, onClose, onSave }: ScenarioModalProps) {
  return (
    <Modal
      title={editing ? '编辑 Mock 场景' : '新建 Mock 场景'}
      open={open}
      onCancel={onClose}
      onOk={onSave}
      confirmLoading={saving}
      destroyOnClose
    >
      <Form form={form} layout="vertical">
        <Form.Item name="name" label="场景名称" rules={[{ required: true, message: '请输入场景名称' }]}>
          <Input placeholder="如：订单中心 Mock" />
        </Form.Item>
        <Form.Item name="description" label="描述">
          <Input.TextArea rows={2} placeholder="说明这套假响应覆盖哪些接口" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

interface RuleEditorProps {
  open: boolean;
  editing: boolean;
  form: FormInstance;
  saving: boolean;
  definitionOptions: Array<{ id: number; name: string; method: string; path: string }>;
  onClose: () => void;
  onSave: () => void;
}

export function MockRuleEditor({ open, editing, form, saving, definitionOptions, onClose, onSave }: RuleEditorProps) {
  return (
    <Drawer
      title={editing ? '编辑响应规则' : '新增响应规则'}
      width={560}
      open={open}
      onClose={onClose}
      extra={<Button type="primary" loading={saving} onClick={onSave}>保存</Button>}
      destroyOnClose
    >
      <Form form={form} layout="vertical">
        <Form.Item name="name" label="规则名称">
          <Input placeholder="如：订单存在时返回详情" />
        </Form.Item>
        <Form.Item
          name="definition_id" label="挂接接口定义"
          extra="挂接后可在「接口定义」详情的 Mock 页看到这条规则"
        >
          <Select
            allowClear
            placeholder="未挂接"
            popupMatchSelectWidth={false}
            showSearch
            optionFilterProp="label"
            options={definitionOptions.map((d) => ({
              value: d.id,
              label: `${d.method} ${d.path} · ${d.name}`,
            }))}
          />
        </Form.Item>
        <Form.Item
          name="priority" label="优先级"
          extra="数字越小越先匹配；留一条小优先级的无条件规则可作兜底响应"
          rules={[{ required: true, message: '请输入优先级' }]}
        >
          <InputNumber min={0} max={10000} style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item label="匹配条件" required extra="全部满足才命中；留空则无条件命中">
          <Form.List name="conditions">
            {(fields, { add, remove }) => (
              <div className="mock-condition-editor">
                {fields.map((field) => (
                  <Space.Compact key={field.key} block style={{ marginBottom: 8 }}>
                    <Form.Item name={[field.name, 'source']} noStyle initialValue="query">
                      <Select options={SOURCE_OPTIONS} style={{ width: '26%' }} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'path']} noStyle>
                      <Input placeholder="路径，如 id / data.orderId" style={{ width: '34%' }} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'operator']} noStyle initialValue="equals">
                      <Select options={OPERATOR_OPTIONS} style={{ width: '20%' }} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'value']} noStyle>
                      <Input placeholder="期望值" style={{ width: '14%' }} />
                    </Form.Item>
                    <Button onClick={() => remove(field.name)} icon={<DeleteOutlined />} style={{ width: '6%' }} />
                  </Space.Compact>
                ))}
                <Button block size="small" icon={<PlusOutlined />} onClick={() => add({ source: 'query', operator: 'equals' })}>
                  加一个条件
                </Button>
              </div>
            )}
          </Form.List>
        </Form.Item>
        <Space.Compact block style={{ marginBottom: 8 }}>
          <Form.Item name="response_status" noStyle>
            <InputNumber min={100} max={599} placeholder="状态码" style={{ width: '30%' }} />
          </Form.Item>
          <Form.Item name="response_body_type" noStyle>
            <Select options={BODY_TYPE_OPTIONS} style={{ width: '35%' }} />
          </Form.Item>
        </Space.Compact>
        {/* 延迟模拟（对标 MeterSphere 高级延迟）：固定值或随机区间，模拟真实网络抖动 */}
        <Form.Item label="响应延迟模拟" style={{ marginBottom: 16 }}>
          <Space.Compact block>
            <Form.Item name="delay_mode" noStyle initialValue="fixed">
              <Select
                options={[{ value: 'fixed', label: '固定延迟' }, { value: 'random', label: '随机区间' }]}
                style={{ width: '30%' }}
              />
            </Form.Item>
            <Form.Item noStyle shouldUpdate={(prev, next) => prev.delay_mode !== next.delay_mode}>
              {({ getFieldValue }) => getFieldValue('delay_mode') === 'random' ? (
                <>
                  <Form.Item name="delay_min_ms" noStyle>
                    <InputNumber min={0} max={60000} placeholder="最小 ms" style={{ width: '25%' }} />
                  </Form.Item>
                  <Form.Item name="delay_max_ms" noStyle>
                    <InputNumber min={0} max={60000} placeholder="最大 ms" style={{ width: '25%' }} />
                  </Form.Item>
                  <span className="muted" style={{ width: '20%', fontSize: 12, lineHeight: '32px' }}>均匀取值</span>
                </>
              ) : (
                <Form.Item name="delay_ms" noStyle>
                  <InputNumber min={0} max={60000} placeholder="延迟 ms" style={{ width: '70%' }} />
                </Form.Item>
              )}
            </Form.Item>
          </Space.Compact>
        </Form.Item>
        <Form.Item
          name="response_body" label="响应体模板"
          extra={<span>支持插值：<code>{'{{query.id}}'}</code>、<code>{'{{body.data.orderId}}'}</code>、<code>{'{{header.x-trace}}'}</code></span>}
        >
          <Input.TextArea rows={10} spellCheck={false} className="api-mono" placeholder='{"code": 0, "data": {"orderId": "{{query.id}}"}}' />
        </Form.Item>
        <Form.Item name="response_headers" label="响应头（JSON 对象）">
          <Input.TextArea rows={2} spellCheck={false} className="api-mono" placeholder='{"x-mock": "fallback"}' />
        </Form.Item>
      </Form>
    </Drawer>
  );
}
