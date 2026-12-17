/** 压测场景编辑抽屉：基础信息、固定压力、分段加压、达标阈值与 k6 脚本。 */
import { Button, Drawer, Form, Input, Select, Space } from 'antd';
import type { FormInstance } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { THRESHOLD_METRICS, THRESHOLD_STATS } from '../lib/metrics';
import type { Scenario } from '../model/types';

interface Props {
  open: boolean;
  scenario: Scenario | null;
  form: FormInstance;
  saving: boolean;
  onClose: () => void;
  onSave: () => void;
}

export default function ScenarioEditorDrawer({ open, scenario, form, saving, onClose, onSave }: Props) {
  return (
      <Drawer
        title={scenario ? '编辑压测场景' : '新建压测场景'}
        width={640} open={open} onClose={onClose}
        extra={<Button type="primary" loading={saving} onClick={onSave}>保存</Button>}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="场景名称" rules={[{ required: true, message: '请输入场景名称' }]}>
            <Input placeholder="如：订单列表页压测" />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input placeholder="如：核心下单链路回归压测" />
          </Form.Item>
          <Form.Item label="压力配置" required extra="设置分段加压后将覆盖此处固定压力">
            <Space.Compact block style={{ marginTop: 8 }}>
              <Form.Item name="vus" noStyle>
                <Input type="number" min={1} placeholder="虚拟用户数" style={{ width: '40%' }} />
              </Form.Item>
              <Form.Item name="duration" noStyle>
                <Input placeholder="持续时间，如 30s / 5m" style={{ width: '60%' }} />
              </Form.Item>
            </Space.Compact>
          </Form.Item>
          <Form.List name="stages">
            {(fields, { add, remove }) => (
              <div className="perf-stage-editor">
                <div className="perf-stage-head">
                  <span>分段加压</span>
                  <Button size="small" icon={<PlusOutlined />} onClick={() => add()}>加一段</Button>
                </div>
                {fields.map((field) => (
                  <Space.Compact key={field.key} block style={{ marginBottom: 8 }}>
                    <Form.Item name={[field.name, 'duration']} noStyle>
                      <Input placeholder="时长，如 30s" style={{ width: '45%' }} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'target']} noStyle>
                      <Input type="number" min={0} placeholder="目标 VU" style={{ width: '40%' }} />
                    </Form.Item>
                    <Button onClick={() => remove(field.name)} icon={<DeleteOutlined />} />
                  </Space.Compact>
                ))}
              </div>
            )}
          </Form.List>
          <Form.List name="thresholds">
            {(fields, { add, remove }) => (
              <div className="perf-stage-editor">
                <div className="perf-stage-head">
                  <span>达标阈值</span>
                  <Button size="small" icon={<PlusOutlined />} onClick={() => add()}>加一条</Button>
                </div>
                {fields.map((field) => (
                  <Space.Compact key={field.key} block style={{ marginBottom: 8 }}>
                    <Form.Item name={[field.name, 'metric']} noStyle>
                      <Select options={THRESHOLD_METRICS} placeholder="指标" style={{ width: '45%' }} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'stat']} noStyle>
                      <Select options={THRESHOLD_STATS.map((stat) => ({ value: stat }))} placeholder="统计值" style={{ width: '22%' }} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'bound']} noStyle>
                      <Input type="number" placeholder="上限" style={{ width: '22%' }} />
                    </Form.Item>
                    <Button onClick={() => remove(field.name)} icon={<DeleteOutlined />} />
                  </Space.Compact>
                ))}
              </div>
            )}
          </Form.List>
          <Form.Item
            name="script" label="k6 脚本"
            rules={[{ validator: (_rule, value) => (!value || !/export\s+const\s+options\b/.test(value) ? Promise.resolve() : Promise.reject(new Error('脚本中禁止声明 export const options，压力配置请在上方表单设置'))) }]}
            extra={<span>示例：P95 响应 <code>&lt;</code> 500ms 记「未达标」；压力与阈值由上方表单注入。</span>}
          >
            <Input.TextArea rows={12} spellCheck={false} className="perf-script" />
          </Form.Item>
        </Form>
      </Drawer>
  );
}
