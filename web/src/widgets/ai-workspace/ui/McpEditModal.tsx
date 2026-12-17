/** MCP 服务编辑弹窗：名称/传输/地址或命令/参数/请求头/环境变量与连接测试。 */
import type { FormInstance } from 'antd';
import { Button, Form, Input, Modal, Select } from 'antd';

interface Props {
  open: boolean;
  saving: boolean;
  testing: boolean;
  form: FormInstance;
  onClose: () => void;
  onSave: () => void;
  onTest: () => void;
}

export default function McpEditModal({ open, saving, testing, form, onClose, onSave, onTest }: Props) {
  return (
    <Modal title="MCP 服务" open={open} confirmLoading={saving} onCancel={onClose} onOk={onSave} okText="保存" width={560} destroyOnHidden>
      <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
        <Form.Item name="id" hidden><Input /></Form.Item>
        <Form.Item name="name" label="服务名称" rules={[{ required: true, message: '请输入名称' }]}>
          <Input placeholder="如：接口文档服务" />
        </Form.Item>
        <Form.Item name="transport_type" label="传输类型" initialValue="http">
          <Select
            options={[
              { value: 'http', label: 'Streamable HTTP' },
              { value: 'sse', label: 'SSE（旧版 MCP）' },
              { value: 'stdio', label: 'stdio（本地进程）' },
            ]}
          />
        </Form.Item>
        <Form.Item noStyle shouldUpdate={(p, c) => p.transport_type !== c.transport_type}>
          {({ getFieldValue }) =>
            getFieldValue('transport_type') === 'stdio' ? (
              <Form.Item name="command" label="启动命令" rules={[{ required: true, message: '请输入启动命令' }]}
                extra="如：npx -y @modelcontextprotocol/server-filesystem">
                <Input placeholder="启动命令，支持带参数" />
              </Form.Item>
            ) : (
              <Form.Item name="url" label="服务地址" rules={[{ required: true, message: '请输入地址' }]}
                extra="Streamable HTTP 传输地址，如 https://example.com/mcp">
                <Input placeholder="https://..." />
              </Form.Item>
            )
          }
        </Form.Item>
        <Form.Item name="args" label="命令行参数（stdio，空格分隔）">
          <Input placeholder="如：/path/to/dir --port 8080" />
        </Form.Item>
        <Form.Item name="headers" label="请求头">
          <Input.TextArea rows={3} placeholder={'Authorization: Bearer xxx\nX-Api-Key: xxx'} />
        </Form.Item>
        <Form.Item name="env" label="环境变量">
          <Input.TextArea rows={3} placeholder={'API_KEY: xxx\nBASE_URL: https://example.com'} />
        </Form.Item>
        <Button onClick={onTest} loading={testing}>测试连接</Button>
      </Form>
    </Modal>
  );
}
