/** 设置页「飞书机器人」面板：自建应用长连接接入、会话绑定、通知出站日志与问答调试。 */
import { useEffect, useState } from 'react';
import { App as AntApp, Button, Form, Input, InputNumber, Select, Space, Switch, Tag } from 'antd';
import { ReloadOutlined, SendOutlined, SyncOutlined } from '@ant-design/icons';
import { listProjectRows } from '../../../entities/session';
import { createFeishuBinding, deleteFeishuBinding, getFeishuConfig, listFeishuBindings, listFeishuChats, listFeishuMessages, patchFeishuBinding, simulateFeishuMessage, testFeishuSend, updateFeishuConfig } from '../api/feishu';
import { ResizableTable } from '../../../shared/ui';
import { MESSAGE_STATUS } from '../config/labels';
import SimResult from './SimResult';
import { errorText } from '../../../shared/lib/errorText';

interface ChatOption {
  chat_id: string;
  name: string;
}

export default function FeishuBotPanel() {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [config, setConfig] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [contacts, setContacts] = useState<ChatOption[]>([]);
  const [contactsError, setContactsError] = useState('');
  const [contactsLoading, setContactsLoading] = useState(false);
  const [projects, setProjects] = useState<{ id: number; name: string }[]>([]);
  const [bindProject, setBindProject] = useState<number[] | undefined>(undefined);
  const [bindChat, setBindChat] = useState('');
  const [bindChatManual, setBindChatManual] = useState('');
  const [bindings, setBindings] = useState<any[]>([]);
  const [simChat, setSimChat] = useState('');
  const [simContent, setSimContent] = useState('');
  const [simLoading, setSimLoading] = useState(false);
  const [simResult, setSimResult] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [messagesTotal, setMessagesTotal] = useState(0);
  const [messagesPage, setMessagesPage] = useState(1);
  const [sendChat, setSendChat] = useState('');
  const [sendLoading, setSendLoading] = useState(false);

  const chatOptions = contacts.map((item) => ({ value: item.chat_id, label: item.name || item.chat_id }));
  const projectOptions = projects.map((item) => ({ value: item.id, label: item.name }));

  const loadConfig = async () => {
    const { data } = await getFeishuConfig();
    setConfig(data);
    form.setFieldsValue({
      ...data,
      app_secret: undefined,
    });
    return data;
  };

  const loadChats = async () => {
    setContactsLoading(true);
    try {
      const { data } = await listFeishuChats();
      setContacts(data.items || []);
      setContactsError('');
    } catch (error: any) {
      setContacts([]);
      setContactsError(errorText(error, '无法获取群列表（长连接未建立或缺少 im:chat 权限）'));
    } finally {
      setContactsLoading(false);
    }
  };

  const loadBindings = async () => {
    const { data } = await listFeishuBindings();
    setBindings(data.items || []);
  };

  const loadMessages = async (page = messagesPage) => {
    const { data } = await listFeishuMessages(page);
    setMessages(data.items || []);
    setMessagesTotal(data.total || 0);
    setMessagesPage(page);
  };

  useEffect(() => {
    void loadConfig().catch(() => undefined);
    void loadBindings().catch(() => undefined);
    void loadMessages().catch(() => undefined);
    listProjectRows().then(({ data }) => {
      const items = Array.isArray(data) ? data : data.items || [];
      setProjects(items.map((item: any) => ({ id: item.id, name: item.name })));
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveConfig = async () => {
    const values = form.getFieldsValue();
    setSaving(true);
    try {
      await updateFeishuConfig({
        ...values,
        app_secret: values.app_secret ? values.app_secret : undefined,
      });
      message.success('飞书机器人配置已保存');
      await loadConfig();
      await loadChats().catch(() => undefined);
    } catch (error: any) {
      message.error(errorText(error, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const refreshConnection = async () => {
    await loadConfig();
    await loadChats();
    message.success('已刷新连接状态');
  };

  const createBinding = async () => {
    const chatId = (bindChatManual.trim() || bindChat || '').trim();
    if (!chatId) {
      message.warning('请选择会话（群或私聊）');
      return;
    }
    try {
      await createFeishuBinding({
        chat_id: chatId,
        chat_name: contacts.find((item) => item.chat_id === chatId)?.name || '',
        chat_type: chatId.endsWith(':o') ? 'p2p' : 'group',
        project_ids: bindProject && bindProject.length ? bindProject : [],
      });
      message.success('绑定已保存');
      setBindChat('');
      setBindChatManual('');
      setBindProject(undefined);
      await loadBindings();
    } catch (error: any) {
      message.error(errorText(error, '绑定失败'));
    }
  };

  const patchBinding = async (id: number, patch: Record<string, unknown>) => {
    try {
      await patchFeishuBinding(id, patch);
      await loadBindings();
    } catch (error: any) {
      message.error(errorText(error, '更新失败'));
    }
  };

  const deleteBinding = async (row: any) => {
    try {
      await deleteFeishuBinding(row.id);
      await loadBindings();
    } catch (error: any) {
      message.error(errorText(error, '删除失败'));
    }
  };

  const testSend = async () => {
    if (!sendChat) {
      message.warning('请选择要发送的会话');
      return;
    }
    setSendLoading(true);
    try {
      await testFeishuSend(sendChat);
      message.success('测试消息已发送');
    } catch (error: any) {
      message.error(errorText(error, '发送失败'));
    } finally {
      setSendLoading(false);
    }
  };

  const simulate = async () => {
    if (!simChat || !simContent.trim()) {
      message.warning('选择会话并输入要模拟的内容');
      return;
    }
    setSimLoading(true);
    try {
      const { data } = await simulateFeishuMessage(simChat, simContent);
      setSimResult(data);
    } catch (error: any) {
      message.error(errorText(error, '模拟失败'));
    } finally {
      setSimLoading(false);
    }
  };

  const scopeLabel = (row: any) => {
    if (row.scope === 'all') return '全部项目';
    if (row.scope === 'multi') return '多个项目';
    return row.project_name || '';
  };

  return (
    <div className="card-panel settings-panel settings-feishu-panel">
      <div className="ai-service-cards">
        <div className={`ai-service-card ${config?.running ? 'is-ok' : 'is-off'}`}>
          <span className="ai-service-dot" />
          <div className="ai-service-body">
            <div className="ai-service-eyebrow">长连接</div>
            <div className="ai-service-name">{config?.running ? '已连接' : '未连接'}</div>
            <div className="ai-service-host">官方长连接 · 无需公网地址</div>
          </div>
          <span className="ai-service-state">{config?.running ? '在线' : '离线'}</span>
        </div>
        <div className="ai-service-card">
          <span className="ai-service-dot" />
          <div className="ai-service-body">
            <div className="ai-service-eyebrow">机器人身份</div>
            <div className="ai-service-name">{config?.bot_open_id || '—'}</div>
            <div className="ai-service-host">出站队列：待投 {config?.outbox?.pending ?? 0} · 失败 {config?.outbox?.failed ?? 0} · 已发 {config?.outbox?.sent ?? 0}</div>
          </div>
        </div>
      </div>

      <Form form={form} layout="vertical" onFinish={saveConfig}>
        <section className="ai-config-group">
          <div className="ai-config-group-head">
            <span className="ai-config-group-title">接入配置</span>
            <Space size={8}>
              <Button size="small" icon={<ReloadOutlined />} loading={contactsLoading} onClick={() => void refreshConnection()}>刷新连接</Button>
            </Space>
          </div>
          <div className="bot-section-tip">
            在 <code>open.feishu.cn</code> 创建企业自建应用：开启「机器人」能力 → 事件订阅选择「使用长连接接收事件」→
            添加事件「接收消息 im.message.receive_v1」→ 开通权限 im:message、im:chat、contact:user.base:readonly，
            然后把 App ID / App Secret 粘贴到下方。长连接不需要公网地址。
          </div>
          <div className="settings-form-grid">
            <Form.Item name="enabled" label="启用飞书机器人" valuePropName="checked" extra="关闭后停止应答与派发；已产生的通知会留在队列中，重新开启后继续投递">
              <Switch checkedChildren="已开启" unCheckedChildren="已关闭" />
            </Form.Item>
            <Form.Item name="app_id" label="App ID">
              <Input placeholder="cli_xxxxxxxx" />
            </Form.Item>
            <Form.Item
              name="app_secret"
              label="App Secret"
              extra={config?.app_secret_configured ? '已配置；留空保持当前值' : undefined}
            >
              <Input.Password placeholder={config?.app_secret_configured ? '留空保持当前密钥' : '未设置，请粘贴 App Secret'} />
            </Form.Item>
            <Form.Item name="domain" label="域名">
              <Select options={[{ value: 'feishu', label: '飞书（国内）' }, { value: 'lark', label: 'Lark（国际）' }]} />
            </Form.Item>
            <Form.Item name="site_url" label="站内地址前缀" extra="用于问答与通知中的缺陷/用例深链，飞书会自动渲染为可点击链接">
              <Input placeholder="http://your-host:3001" />
            </Form.Item>
          </div>
        </section>

        <section className="ai-config-group">
          <div className="ai-config-group-head"><span className="ai-config-group-title">应答策略</span></div>
          <div className="settings-form-grid">
            <Form.Item name="at_only" label="群内仅 @机器人 才应答" valuePropName="checked" extra="关闭后群里所有文本消息都会进入问答，可能造成刷屏">
              <Switch checkedChildren="仅 @ 应答" unCheckedChildren="全量应答" />
            </Form.Item>
            <Form.Item name="qa_enabled" label="启用知识库问答" valuePropName="checked" extra="关闭后机器人只保留绑定类命令，不再回答问题">
              <Switch checkedChildren="已开启" unCheckedChildren="已关闭" />
            </Form.Item>
            <Form.Item name="qa_bound_only" label="仅已绑定会话应答" valuePropName="checked" extra="开启后，未绑定的会话 @ 机器人只收到绑定引导；关闭则问答全局开放">
              <Switch checkedChildren="仅绑定会话" unCheckedChildren="全局应答" />
            </Form.Item>
            <Form.Item
              name="write_enabled"
              label="允许会话创建数据"
              valuePropName="checked"
              extra="开启后，已绑定单一项目的会话里 @ 机器人可代建缺陷与测试用例（单次对话限 3 个缺陷 / 10 条用例）；模拟提问不会落库"
            >
              <Switch checkedChildren="已开启" unCheckedChildren="已关闭" />
            </Form.Item>
            <Form.Item name="rate_per_minute" label="每人每分钟提问上限" extra="超出后回复一次限流提示，随后静默丢弃">
              <InputNumber min={1} max={60} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="admin_open_ids" label="命令管理员 open_id" extra="允许在会话里执行「绑定 / 解绑」的成员；可从 ou_ 开头的 open_id 手填，回车多个">
              <Select mode="tags" placeholder="输入 open_id 后回车" open={false} />
            </Form.Item>
          </div>
          <Space wrap>
            <Button type="primary" htmlType="submit" loading={saving}>保存配置</Button>
          </Space>
        </section>
      </Form>

      <section className="bot-block">
        <div className="ai-config-group-head">
          <span className="ai-config-group-title">会话绑定</span>
          <span className="muted">{contactsError || `机器人所在群 ${contacts.length} 个`}</span>
        </div>
        <div className="bot-bind-row">
          <Select
            showSearch
            allowClear
            placeholder="项目（多选；留空 = 全部项目）"
            mode="multiple"
            value={bindProject}
            optionFilterProp="label"
            onChange={setBindProject}
            options={projectOptions}
          />
          <Select
            showSearch
            allowClear
            value={bindChat || undefined}
            onChange={(next) => setBindChat(next || '')}
            options={chatOptions}
            placeholder="从群/私聊列表选择"
            loading={contactsLoading}
          />
          <Input
            placeholder="或手动填会话 ID（oc_ 开头）"
            value={bindChatManual}
            onChange={(event) => setBindChatManual(event.target.value)}
          />
          <Button type="primary" onClick={() => void createBinding()}>绑定</Button>
        </div>
        <ResizableTable
          rowKey="id"
          size="small"
          dataSource={bindings}
          columns={[
            { title: '会话', dataIndex: 'chat_name', render: (value: string, row: any) => value || row.chat_id },
            { title: '类型', dataIndex: 'chat_type', width: 70 },
            { title: '通知范围', key: 'scope', width: 130, render: (_: unknown, row: any) => scopeLabel(row) },
            { title: '通知推送', dataIndex: 'enabled', width: 110, render: (value: number, row: any) => <Switch size="small" checked={value === 1} onChange={(checked) => void patchBinding(row.id, { enabled: checked })} /> },
            { title: '知识库问答', dataIndex: 'ai_qa_enabled', width: 120, render: (value: number, row: any) => <Switch size="small" checked={value === 1} onChange={(checked) => void patchBinding(row.id, { ai_qa_enabled: checked })} /> },
            {
              title: '操作',
              key: 'actions',
              width: 70,
              render: (_: unknown, row: any) => <Button size="small" danger onClick={() => void deleteBinding(row)}>删除</Button>,
            },
          ]}
          pagination={false}
        />
      </section>

      <section className="bot-block">
        <div className="ai-config-group-head"><span className="ai-config-group-title">测试与调试</span></div>
        <div className="bot-bind-row">
          <Select
            showSearch
            allowClear
            value={sendChat || undefined}
            onChange={(next) => setSendChat(next || '')}
            options={chatOptions}
            placeholder="选择测试会话"
          />
          <Button icon={<SendOutlined />} loading={sendLoading} onClick={() => void testSend()}>发送测试消息</Button>
        </div>
        <div className="bot-simulate">
          <Select
            showSearch
            allowClear
            value={simChat || undefined}
            onChange={(next) => setSimChat(next || '')}
            options={chatOptions}
            placeholder="选择已绑定会话"
          />
          <Input.TextArea
            autoSize={{ minRows: 1, maxRows: 4 }}
            value={simContent}
            onChange={(event) => setSimContent(event.target.value)}
            placeholder="输入模拟提问，如：登录用例有哪些"
          />
          <Button type="primary" loading={simLoading} onClick={() => void simulate()}>模拟提问</Button>
        </div>
        {simResult && <SimResult result={simResult} />}
      </section>

      <section className="bot-block">
        <div className="ai-config-group-head">
          <span className="ai-config-group-title">消息日志</span>
          <Button size="small" icon={<SyncOutlined />} onClick={() => void loadMessages()}>刷新</Button>
        </div>
        <ResizableTable
          rowKey="id"
          size="small"
          dataSource={messages}
          columns={[
            { title: '时间', dataIndex: 'created_at', width: 150 },
            { title: '方向', dataIndex: 'direction', width: 70, render: (value: string) => (value === 'inbound' ? '收到' : '回复') },
            { title: '发送者', dataIndex: 'sender_name', width: 120 },
            { title: '类型', dataIndex: 'kind', width: 90, render: (value: string) => ({ qa: '问答', help: '帮助', status: '状态', bind_ok: '绑定', bind_denied: '绑定拒绝', bind_failed: '绑定失败', unbind_ok: '解绑', reply: '回复', rate_limited: '限流' }[value as string] || value) },
            { title: '内容', dataIndex: 'content', ellipsis: true },
            { title: '状态', dataIndex: 'status', width: 90, render: (value: string) => <Tag color={(MESSAGE_STATUS[value] || { color: 'default' }).color}>{(MESSAGE_STATUS[value] || { label: value }).label}</Tag> },
          ]}
          pagination={{
            current: messagesPage,
            pageSize: 20,
            total: messagesTotal,
            showSizeChanger: false,
            onChange: (page) => void loadMessages(page),
          }}
        />
      </section>
    </div>
  );
}
