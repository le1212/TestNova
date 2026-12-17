/** 用例生成模板管理：模板正文注入 AI 提示词，设计方法限定覆盖展开。 */
import { useEffect, useState } from 'react';
import { App as AntApp, Button, Checkbox, Form, Input, Modal, Popconfirm, Space, Tag } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { getCaseGenerationTemplates, saveCaseGenerationTemplate } from '../../../entities/settings';
import { errorText } from '../../../shared/lib/errorText';

interface GenTemplate {
  id: string;
  name: string;
  system_template: string;
  design_methods: string[];
  updated_at: string;
}

const DESIGN_METHOD_OPTIONS = ['等价类', '边界值', '决策表', '状态迁移', '场景', '错误推测', '正交组合', '因果图', '探索性'].map((m) => ({ label: m, value: m }));

export function CaseGenerationTemplateSection() {
  const { message } = AntApp.useApp();
  const [templates, setTemplates] = useState<GenTemplate[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<GenTemplate | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await getCaseGenerationTemplates();
      setTemplates(data.templates || []);
      setActiveId(data.active_id || null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const openEditor = (template: GenTemplate | null) => {
    setEditing(template);
    form.setFieldsValue(template ? {
      name: template.name,
      system_template: template.system_template,
      design_methods: template.design_methods,
    } : { name: '', system_template: '', design_methods: [] });
    setEditorOpen(true);
  };

  const save = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      await saveCaseGenerationTemplate({ action: 'save', id: editing?.id, ...values });
      message.success(editing ? '模板已更新' : '模板已创建');
      setEditorOpen(false);
      await load();
    } catch (error: any) {
      message.error(errorText(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const mutate = async (action: 'delete' | 'activate', id: string) => {
    try {
      await saveCaseGenerationTemplate({ action, id });
      message.success(action === 'delete' ? '模板已删除' : '已设为默认模板');
      await load();
    } catch (error: any) {
      message.error(errorText(error, '操作失败'));
    }
  };

  return (
    <section className="ai-config-group">
      <div className="ai-config-group-head">
        <span className="ai-config-group-title">用例生成模板</span>
        <Button size="small" icon={<PlusOutlined />} onClick={() => openEditor(null)}>新建模板</Button>
      </div>
      <div className="muted" style={{ fontSize: 12, marginBottom: 12 }}>
        模板正文会作为「团队用例规范」注入 AI 生成提示词；设计方法限定 AI 展开覆盖项时所用的方法。请勿在模板中放置敏感信息。
      </div>
      {loading ? (
        <div className="muted">加载中…</div>
      ) : !templates.length ? (
        <div className="muted">暂无自定义模板，AI 将使用内置生成规范。</div>
      ) : (
        <div className="case-template-list">
          {templates.map((template) => (
            <div key={template.id} className={`case-template-row ${activeId === template.id ? 'is-active' : ''}`}>
              <div className="case-template-info">
                <Space size={4}>
                  <strong>{template.name}</strong>
                  {activeId === template.id && <Tag color="processing">默认</Tag>}
                  {template.design_methods.length > 0 && <Tag>{template.design_methods.join('、')}</Tag>}
                  {template.system_template.trim() ? null : <Tag>无正文（仅方法限定）</Tag>}
                </Space>
                <div className="muted" style={{ fontSize: 12 }}>更新于 {template.updated_at}</div>
              </div>
              <Space size={4}>
                {activeId !== template.id && <Button size="small" onClick={() => void mutate('activate', template.id)}>设为默认</Button>}
                <Button size="small" onClick={() => openEditor(template)}>编辑</Button>
                <Popconfirm title={`删除模板「${template.name}」？`} onConfirm={() => void mutate('delete', template.id)}>
                  <Button size="small" danger>删除</Button>
                </Popconfirm>
              </Space>
            </div>
          ))}
        </div>
      )}

      <Modal
        title={editing ? '编辑模板' : '新建模板'}
        open={editorOpen}
        onCancel={() => setEditorOpen(false)}
        onOk={() => void save()}
        confirmLoading={saving}
        width={640}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="模板名称" rules={[{ required: true, message: '请输入模板名称' }]}>
            <Input placeholder="如：电商订单域用例规范" />
          </Form.Item>
          <Form.Item name="design_methods" label="设计方法限定" extra="勾选后 AI 仅用这些方法展开覆盖项；不勾选 = 不限制">
            <Checkbox.Group options={DESIGN_METHOD_OPTIONS} />
          </Form.Item>
          <Form.Item
            name="system_template"
            label="模板正文"
            extra="作为系统提示词注入；写团队用例范式（步骤结构/字段要求/禁则）。留空 = 仅用方法限定。"
          >
            <Input.TextArea rows={10} spellCheck={false} placeholder={'示例：\n1. 用例标题统一「对象+动作+预期结果」结构；\n2. 涉及金额的用例必须同时覆盖正数与 0；\n3. 每条用例步骤不超过 8 步。'} />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}

