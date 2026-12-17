/** 外发消息模板：企微/飞书群机器人文案按通知类型自定义，占位符替换。 */
import { useEffect, useState } from 'react';
import { App as AntApp, Button, Form, Input, Modal, Popconfirm, Select, Space, Switch, Table, Tag } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { NOTIFICATION_TYPE_GROUPS } from '../../notifications';
import { getNotificationTemplates, saveNotificationTemplates } from '../../../entities/settings';
import { errorText } from '../../../shared/lib/errorText';

interface NotificationTemplateView {
  id: string;
  name: string;
  type: string;
  title_template: string;
  content_template: string;
  enabled: boolean;
}

/** 外发消息模板（三期）：企微/飞书群机器人文案按通知类型自定义，占位符替换；站内通知不受影响。 */
export function NotificationTemplatesSection() {
  const { message } = AntApp.useApp();
  const [templates, setTemplates] = useState<NotificationTemplateView[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<NotificationTemplateView | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState<string>('');
  const [titleTemplate, setTitleTemplate] = useState('');
  const [contentTemplate, setContentTemplate] = useState('');
  const [enabled, setEnabled] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await getNotificationTemplates();
      setTemplates(Array.isArray((data as { templates?: NotificationTemplateView[] }).templates) ? (data as { templates: NotificationTemplateView[] }).templates : []);
    } catch {
      setTemplates([]);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const typeOptions = NOTIFICATION_TYPE_GROUPS.flatMap((group: { label: string; options: Array<{ value: string; label: string }> }) => group.options)
    .filter((option, index, all) => all.findIndex((item) => item.value === option.value) === index);
  const typeLabelOf = (value: string) => typeOptions.find((option) => option.value === value)?.label || value;

  const openEditor = (template?: NotificationTemplateView) => {
    setEditing(template || null);
    setName(template?.name || '');
    setType(template?.type || (typeOptions[0]?.value ?? ''));
    setTitleTemplate(template?.title_template || '');
    setContentTemplate(template?.content_template || '');
    setEnabled(template?.enabled ?? true);
    setEditorOpen(true);
  };

  const save = async () => {
    const next = editing
      ? templates.map((item) => (item.id === editing.id ? { id: item.id, name, type, title_template: titleTemplate, content_template: contentTemplate, enabled } : item))
      : [...templates, { id: `tpl-${Date.now()}`, name, type, title_template: titleTemplate, content_template: contentTemplate, enabled }];
    setSaving(true);
    try {
      const { data } = await saveNotificationTemplates({ templates: next });
      setTemplates(Array.isArray((data as { templates?: NotificationTemplateView[] }).templates) ? (data as { templates: NotificationTemplateView[] }).templates : []);
      setEditorOpen(false);
      message.success('外发模板已保存');
    } catch (error: any) {
      message.error(errorText(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    setSaving(true);
    try {
      const { data } = await saveNotificationTemplates({ templates: templates.filter((item) => item.id !== id) });
      setTemplates(Array.isArray((data as { templates?: NotificationTemplateView[] }).templates) ? (data as { templates: NotificationTemplateView[] }).templates : []);
      message.success('模板已删除');
    } catch (error: any) {
      message.error(errorText(error, '删除失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="ai-config-group">
      <div className="ai-config-group-head">
        <span className="ai-config-group-title">外发消息模板</span>
        <Button icon={<PlusOutlined />} onClick={() => openEditor()}>新建模板</Button>
      </div>
      <div style={{ marginBottom: 12, fontSize: 12, lineHeight: '20px', color: 'var(--text-2)' }}>
        仅作用于企业微信 / 飞书群机器人推送（站内通知不受影响）。每个通知类型只允许一条启用模板；
        占位符：{'{{project}} {{type}} {{title}} {{content}} {{link}}'}，未命中的通知走默认文案。
      </div>
      <Table
        size="small"
        rowKey="id"
        loading={loading}
        pagination={false}
        dataSource={templates}
        locale={{ emptyText: '尚未配置外发模板，全部通知按默认文案推送。' }}
        columns={[
          { title: '名称', dataIndex: 'name', render: (value: string, row: NotificationTemplateView) => <span><b>{value}</b>{!row.enabled && <Tag style={{ marginLeft: 6 }}>已停用</Tag>}</span> },
          { title: '通知类型', dataIndex: 'type', width: 180, render: (value: string) => typeLabelOf(value) },
          { title: '标题模板', dataIndex: 'title_template', ellipsis: true },
          { title: '正文模板', dataIndex: 'content_template', ellipsis: true },
          {
            title: '操作',
            width: 140,
            render: (_: unknown, row: NotificationTemplateView) => (
              <Space size={4}>
                <Button size="small" onClick={() => openEditor(row)}>编辑</Button>
                <Popconfirm title={`删除模板「${row.name}」？`} okText="删除" okButtonProps={{ danger: true }} onConfirm={() => void remove(row.id)}>
                  <Button size="small" danger>删除</Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal
        title={editing ? '编辑外发模板' : '新建外发模板'}
        open={editorOpen}
        onCancel={() => setEditorOpen(false)}
        onOk={() => void save()}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <Form layout="vertical">
          <Form.Item label="模板名称" required>
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} placeholder="如「缺陷解决提醒」" />
          </Form.Item>
          <Form.Item label="通知类型" required extra="每个类型仅一条模板，命中后该类型全部外发按此文案">
            <Select options={typeOptions} value={type} onChange={(value) => setType(value)} showSearch optionFilterProp="label" />
          </Form.Item>
          <Form.Item label="标题模板" extra="留空 = 保留默认标题。可用占位符：{'{{project}} {{type}} {{title}} {{link}}'}">
            <Input value={titleTemplate} onChange={(event) => setTitleTemplate(event.target.value)} maxLength={200} placeholder="【{{project}}】{{title}}" />
          </Form.Item>
          <Form.Item label="正文模板" extra="留空 = 保留默认正文。可用占位符：{'{{content}} {{link}}'}">
            <Input.TextArea rows={3} value={contentTemplate} onChange={(event) => setContentTemplate(event.target.value)} maxLength={1000} placeholder={'{{content}}\n详情：{{link}}'} />
          </Form.Item>
          <Form.Item label="启用">
            <Switch checked={enabled} onChange={(value) => setEnabled(value)} />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
