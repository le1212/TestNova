import {
  useEffect,
  useState } from 'react';
import { App as AntApp,
  Button,
  Drawer,
  Form,
  Input,
  List,
  Popconfirm,
  Tooltip,
  Empty,
} from 'antd';
import type { FormListFieldData, FormListOperation } from 'antd';
import {
  CalendarOutlined, DeleteOutlined, EditOutlined, GlobalOutlined,
  PlusOutlined, QuestionCircleOutlined, SettingOutlined,
} from '@ant-design/icons';
import { createAutomationEnvironment, deleteAutomationEnvironment, listAutomationEnvironments, updateAutomationEnvironment } from '../../../entities/automation';
import { errorText } from '../../../shared/lib/errorText';

type Environment = {
  id: number;
  name: string;
  base_url: string;
  variable_keys?: string[];
  created_at?: string;
};
type VariableField = { key?: string; value?: string; configured?: boolean };
type EnvironmentFormValues = {
  name?: string;
  base_url?: string;
  variables?: VariableField[];
};
type AutomationEnvironmentManagerProps = {
  projectId?: number;
  open: boolean;
  onClose: () => void;
};

function variablesPayload(values: VariableField[]) {
  const variables: Record<string, string> = {};
  const retain_variable_keys: string[] = [];
  for (const item of values) {
    const key = item?.key?.trim();
    if (!key) continue;
    if (item.configured && !item.value) retain_variable_keys.push(key);
    else if (item.value) variables[key] = item.value;
  }
  return { variables, retain_variable_keys };
}

function environmentFormValues(environment: Environment): EnvironmentFormValues {
  return {
    name: environment.name,
    base_url: environment.base_url,
    variables: (environment.variable_keys ?? []).map((key) => ({ key, value: '', configured: true })),
  };
}

export default function AutomationEnvironmentManager({ projectId, open, onClose }: AutomationEnvironmentManagerProps) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<EnvironmentFormValues>();
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<Environment | null>(null);

  const load = async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const { data } = await listAutomationEnvironments(projectId);
      setEnvironments(data || []);
    } catch (error: any) {
      message.error(errorText(error, '加载自动化环境失败'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { if (open) void load(); }, [open, projectId]);

  const resetEditor = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ variables: [] });
  };

  const edit = (environment: Environment) => {
    setEditing(environment);
    form.setFieldsValue(environmentFormValues(environment));
  };

  const save = async (values: EnvironmentFormValues) => {
    if (!projectId) return;
    setSaving(true);
    try {
      const payload = {
        name: values.name?.trim(),
        base_url: values.base_url?.trim(),
        ...variablesPayload(values.variables || []),
      };
      if (editing) await updateAutomationEnvironment(editing.id, payload);
      else await createAutomationEnvironment({ project_id: projectId, ...payload });
      message.success(editing ? '自动化环境已更新' : '自动化环境已创建');
      resetEditor();
      await load();
    } catch (error: any) {
      message.error(errorText(error, '保存自动化环境失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (environment: Environment) => {
    try {
      await deleteAutomationEnvironment(environment.id);
      if (editing?.id === environment.id) resetEditor();
      message.success('自动化环境已删除');
      await load();
    } catch (error: any) {
      message.error(errorText(error, '删除自动化环境失败'));
    }
  };

  const renderVariableFields = (fields: FormListFieldData[], { add, remove: removeField }: FormListOperation) => (
    <div className="automation-environment-variables">
      <div className="automation-environment-variable-label">
        环境变量
        <Tooltip title="变量会加密保存，仅在自动化运行时使用"><QuestionCircleOutlined /></Tooltip>
      </div>
      {fields.map((field) => (
        <div className="automation-environment-variable" key={field.key}>
          <Form.Item name={[field.name, 'key']} rules={[{ required: true, message: '变量名不能为空' }]}>
            <Input placeholder="例如：USERNAME" />
          </Form.Item>
          <Form.Item name={[field.name, 'value']}>
            <Input.Password visibilityToggle={false} placeholder="留空保持已配置的值" />
          </Form.Item>
          <Form.Item name={[field.name, 'configured']} hidden />
          <Tooltip title="删除变量">
            <Button type="text" danger icon={<DeleteOutlined />} aria-label="删除环境变量" onClick={() => removeField(field.name)} />
          </Tooltip>
        </div>
      ))}
      <Button className="automation-environment-add-variable" type="dashed" icon={<PlusOutlined />} onClick={() => add({ key: '', value: '', configured: false })}>
        添加环境变量
      </Button>
    </div>
  );

  const renderEnvironment = (environment: Environment) => (
    <List.Item className="automation-environment-card">
      <div className="automation-environment-card-icon"><GlobalOutlined /></div>
      <div className="automation-environment-card-main">
        <strong>{environment.name}</strong>
        <a href={environment.base_url} target="_blank" rel="noreferrer">{environment.base_url}</a>
        <span>
          <SettingOutlined />
          {environment.variable_keys?.length ? `已配置 ${environment.variable_keys.length} 个环境变量` : '未配置环境变量'}
        </span>
      </div>
      <div className="automation-environment-card-side">
        <small><CalendarOutlined /> 创建于 {environment.created_at || '暂无记录'}</small>
        <div className="automation-environment-card-actions">
          <Button type="link" icon={<EditOutlined />} onClick={() => edit(environment)}>编辑</Button>
          <span aria-hidden="true" />
          <Popconfirm title="删除该环境？" description="后续自动化任务将不能选择它。" onConfirm={() => void remove(environment)} okText="删除" cancelText="取消">
            <Button type="link" danger icon={<DeleteOutlined />}>删除</Button>
          </Popconfirm>
        </div>
      </div>
    </List.Item>
  );

  return (
    <Drawer
      className="automation-environment-drawer"
      title={<div className="automation-environment-drawer-title"><strong>项目自动化环境</strong></div>}
      open={open}
      onClose={onClose}
      width={680}
      destroyOnClose
      styles={{ body: { display: 'flex', flexDirection: 'column', padding: '24px 28px 22px' } }}
    >
      <div className="automation-environment-manager">
        <section className="automation-environment-create" aria-labelledby="automation-environment-form-title">
          <div className="automation-environment-heading">
            <i aria-hidden="true" />
            <h2 id="automation-environment-form-title">{editing ? '编辑环境' : '创建新环境'}</h2>
          </div>
          <Form form={form} layout="vertical" onFinish={save} initialValues={{ variables: [] }}>
            <div className="automation-environment-form-grid">
              <Form.Item name="name" label="环境名称" rules={[{ required: true, message: '请输入环境名称' }]}>
                <Input placeholder="例如：测试、预发、生产" />
              </Form.Item>
              <Form.Item name="base_url" label="环境地址" rules={[{ required: true, type: 'url', message: '请输入以 http:// 或 https:// 开头的地址' }]}>
                <Input prefix={<GlobalOutlined />} placeholder="https://test.example.com" />
              </Form.Item>
            </div>

            <Form.List name="variables">{renderVariableFields}</Form.List>

            <div className="automation-environment-form-actions">
              <Button type="primary" size="large" htmlType="submit" loading={saving} icon={<PlusOutlined />}>
                {editing ? '保存环境' : '创建环境'}
              </Button>
              {editing && <Button size="large" onClick={resetEditor}>取消编辑</Button>}
            </div>
          </Form>
        </section>

        <section className="automation-environment-configured" aria-labelledby="configured-environments-title">
          <div className="automation-environment-heading">
            <i aria-hidden="true" />
            <h2 id="configured-environments-title">已配置环境</h2>
            <span className="automation-environment-count">{environments.length}</span>
          </div>
          <List
            className="automation-environment-list"
            loading={loading}
            dataSource={environments}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未配置环境地址" /> }}
            renderItem={renderEnvironment}
          />
        </section>
      </div>
    </Drawer>
  );
}
