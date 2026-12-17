/** 接口定义工作台：定义新建/编辑抽屉。 */
import type { ApiDefinition, HeaderRow } from './definitionTypes';
import { useEffect, useState } from 'react';
import { App as AntApp, AutoComplete, Button, Drawer, Form, Input, Select, Space } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { createDefinition, updateDefinition, METHOD_COLOR } from '../../../entities/api-test';
import { useStore } from '../../../entities/session';
import { BODY_TYPE_OPTIONS } from './workbenchShared';
import { errorText } from '../../../shared/lib/errorText';

export interface DefinitionEditorProps {
  open: boolean;
  editing: ApiDefinition | null;
  folderOptions: string[];
  presetFolder: string;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

export function DefinitionEditor({ open, editing, folderOptions, presetFolder, onClose, onSaved }: DefinitionEditorProps) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const projectId = useStore((state) => state.project?.id);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      let headers: HeaderRow[] = [];
      try {
        const parsed = JSON.parse(editing.headers || '[]');
        if (Array.isArray(parsed)) headers = parsed;
      } catch { /* 非法 JSON 视为空表 */ }
      form.setFieldsValue({
        name: editing.name,
        method: editing.method,
        path: editing.path,
        folder: editing.folder,
        body_type: editing.body_type,
        body: editing.body,
        response_definition: editing.response_definition,
        description: editing.description,
        headers: headers.length ? headers : [{ key: '', value: '' }],
      });
    } else {
      form.setFieldsValue({
        name: '', method: 'GET', path: '/', folder: presetFolder, body_type: 'none',
        body: '', response_definition: '', description: '', headers: [{ key: '', value: '' }],
      });
    }
  }, [open, editing, presetFolder, form]);

  const save = async () => {
    const values = await form.validateFields();
    // 空 key 的占位行不落库；headers 序列化为 JSON 数组（服务端契约：headers(JSON字符串数组)）
    const headers = (values.headers || [])
      .filter((row: HeaderRow) => row && String(row.key || '').trim())
      .map((row: HeaderRow) => ({ key: String(row.key).trim(), value: String(row.value ?? '') }));
    const payload = {
      name: String(values.name).trim(),
      method: values.method,
      path: String(values.path).trim(),
      folder: String(values.folder || '').trim(),
      body_type: values.body_type || 'none',
      body: String(values.body || ''),
      response_definition: String(values.response_definition || ''),
      description: String(values.description || ''),
      headers,
    };
    setSaving(true);
    try {
      if (editing) {
        await updateDefinition(editing.id, payload);
        message.success('定义已更新');
      } else {
        await createDefinition({ ...payload, project_id: projectId });
        message.success('定义已创建');
      }
      onClose();
      await onSaved();
    } catch (error: any) {
      message.error(errorText(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title={editing ? '编辑接口定义' : '新建接口定义'}
      width={560}
      open={open}
      onClose={onClose}
      extra={<Button type="primary" loading={saving} onClick={() => void save()}>保存</Button>}
      destroyOnClose
    >
      <Form form={form} layout="vertical">
        <Space.Compact block style={{ marginBottom: 16 }}>
          <Form.Item name="method" noStyle>
            <Select
              options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => ({
                value: m, label: <b style={{ color: METHOD_COLOR[m] }}>{m}</b>,
              }))}
              style={{ width: 110 }}
            />
          </Form.Item>
          <Form.Item name="path" noStyle rules={[{ required: true, message: '请输入接口路径' }]}>
            <Input placeholder="/api/orders/{id}" style={{ flex: 1 }} />
          </Form.Item>
        </Space.Compact>
        <Form.Item name="name" label="接口名称" rules={[{ required: true, message: '请输入接口名称' }]}>
          <Input placeholder="如：查询订单详情" />
        </Form.Item>
        <Form.Item name="folder" label="所属目录" extra="留空为定义根目录；与集合目录共用一棵树">
          <AutoComplete
            options={folderOptions.map((value) => ({ value }))}
            placeholder="如：订单中心"
            filterOption={(input, option) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
          />
        </Form.Item>
        <Form.Item label="请求头" style={{ marginBottom: 8 }}>
          <Form.List name="headers">
            {(fields, { add, remove }) => (
              <div className="api-def-kv-list">
                {fields.map((field) => (
                  <Space.Compact key={field.key} block style={{ marginBottom: 8 }}>
                    <Form.Item name={[field.name, 'key']} noStyle>
                      <Input placeholder="名称，如 Authorization" style={{ width: '36%' }} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'value']} noStyle>
                      <Input placeholder="值，支持 {{变量}}" style={{ flex: 1 }} />
                    </Form.Item>
                    <Button
                      icon={<DeleteOutlined />}
                      disabled={fields.length === 1}
                      onClick={() => remove(field.name)}
                      style={{ width: 40 }}
                    />
                  </Space.Compact>
                ))}
                <Button block size="small" type="dashed" icon={<PlusOutlined />} onClick={() => add({ key: '', value: '' })}>
                  添加请求头
                </Button>
              </div>
            )}
          </Form.List>
        </Form.Item>
        <Form.Item name="body_type" label="请求体类型">
          <Select options={BODY_TYPE_OPTIONS} />
        </Form.Item>
        <Form.Item name="body" label="请求体样例">
          <Input.TextArea rows={5} spellCheck={false} placeholder='{"id": 1}' />
        </Form.Item>
        <Form.Item name="response_definition" label="响应契约样例" extra="供编写断言时对照">
          <Input.TextArea rows={6} spellCheck={false} placeholder='{"code": 0, "data": {...}}' />
        </Form.Item>
        <Form.Item name="description" label="描述">
          <Input.TextArea rows={2} placeholder="如：订单中心的查询类接口" />
        </Form.Item>
      </Form>
    </Drawer>
  );
}

/* ---------- OpenAPI 两步导入（第一步选文档，第二步展示结果；服务端无预览接口，不做假预览） ---------- */
