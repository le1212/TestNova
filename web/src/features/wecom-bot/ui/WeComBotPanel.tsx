/** 设置页「企业微信机器人」面板：群机器人 webhook 管理、启停、测试发送、出站队列。 */
import { useEffect, useState } from 'react';
import { App as AntApp, Button, Input, Select, Space, Switch, Tag } from 'antd';
import { ReloadOutlined, SendOutlined, SyncOutlined } from '@ant-design/icons';
import { listProjectRows } from '../../../entities/session';
import { createWecomRobot, deleteWecomRobot, dispatchWecomNow, listWecomRobots, patchWecomRobot, testWecomRobot } from '../api/wecom';
import { ResizableTable } from '../../../shared/ui';
import { errorText } from '../../../shared/lib/errorText';

export default function WeComBotPanel() {
  const { message } = AntApp.useApp();
  const [robots, setRobots] = useState<any[]>([]);
  const [outbox, setOutbox] = useState<{ pending: number; failed: number; sent: number }>({ pending: 0, failed: 0, sent: 0 });
  const [projects, setProjects] = useState<{ id: number; name: string }[]>([]);
  const [name, setName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [projectIds, setProjectIds] = useState<number[] | undefined>(undefined);
  const [creating, setCreating] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [dispatching, setDispatching] = useState(false);

  const projectOptions = projects.map((item) => ({ value: item.id, label: item.name }));

  const loadRobots = async () => {
    const { data } = await listWecomRobots();
    setRobots(data.items || []);
    setOutbox(data.outbox || { pending: 0, failed: 0, sent: 0 });
  };

  useEffect(() => {
    void loadRobots().catch(() => undefined);
    listProjectRows().then(({ data }) => {
      const items = Array.isArray(data) ? data : data.items || [];
      setProjects(items.map((item: any) => ({ id: item.id, name: item.name })));
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createRobot = async () => {
    if (!webhookUrl.trim()) {
      message.warning('请粘贴群机器人 webhook 地址');
      return;
    }
    setCreating(true);
    try {
      await createWecomRobot({ name: name.trim(), webhook_url: webhookUrl.trim(), project_ids: projectIds && projectIds.length ? projectIds : [] });
      message.success('机器人已添加');
      setName('');
      setWebhookUrl('');
      setProjectIds(undefined);
      await loadRobots();
    } catch (error: any) {
      message.error(errorText(error, '添加失败'));
    } finally {
      setCreating(false);
    }
  };

  const patchRobot = async (id: number, patch: Record<string, unknown>) => {
    try {
      await patchWecomRobot(id, patch);
      await loadRobots();
    } catch (error: any) {
      message.error(errorText(error, '更新失败'));
    }
  };

  const deleteRobot = async (row: any) => {
    try {
      await deleteWecomRobot(row.id);
      await loadRobots();
    } catch (error: any) {
      message.error(errorText(error, '删除失败'));
    }
  };

  const testSend = async (row: any) => {
    setTestingId(row.id);
    try {
      await testWecomRobot(row.id);
      message.success('测试消息已发送到对应企业微信群');
    } catch (error: any) {
      message.error(errorText(error, '发送失败'));
    } finally {
      setTestingId(null);
    }
  };

  const dispatchNow = async () => {
    setDispatching(true);
    try {
      const { data } = await dispatchWecomNow();
      message.success(`已派发：成功 ${data.sent || 0} 条，失败 ${data.failed || 0} 条`);
      await loadRobots();
    } catch (error: any) {
      message.error(errorText(error, '派发失败'));
    } finally {
      setDispatching(false);
    }
  };

  const webhookTail = (url: string) => {
    const key = url.split('key=')[1] || '';
    return key ? `…${key.slice(0, 6)}…${key.slice(-4)}` : url;
  };

  return (
    <div className="card-panel settings-panel settings-feishu-panel">
      <div className="ai-service-cards">
        <div className="ai-service-card is-ok">
          <span className="ai-service-dot" />
          <div className="ai-service-body">
            <div className="ai-service-eyebrow">通知通道</div>
            <div className="ai-service-name">企业微信群机器人</div>
            <div className="ai-service-host">webhook 直发 · 无需公网地址 · 无需企业认证</div>
          </div>
          <span className="ai-service-state">{robots.filter((row) => row.enabled === 1).length} 个启用</span>
        </div>
        <div className="ai-service-card">
          <span className="ai-service-dot" />
          <div className="ai-service-body">
            <div className="ai-service-eyebrow">出站队列</div>
            <div className="ai-service-name">待投 {outbox.pending} · 失败 {outbox.failed} · 已发 {outbox.sent}</div>
            <div className="ai-service-host">失败自动重试 6 次（指数退避）</div>
          </div>
        </div>
      </div>

      <section className="bot-block">
        <div className="ai-config-group-head">
          <span className="ai-config-group-title">添加机器人</span>
        </div>
        <div className="bot-section-tip">
          在企业微信群聊右键 →「添加群机器人」→ 复制 webhook 地址粘贴到下方。
          群机器人只能向群里发通知（缺陷动态、版本提醒等）；群内 @ 问答需要公网回调地址，暂不提供。
          一个群只挂一个机器人：改通知范围用「多选项目」即可，重复添加同地址会被拒绝，多个机器人覆盖同一项目会在群里重复发同一条通知。
        </div>
        <div className="wecom-bind-row">
          <Input placeholder="备注名（如：缺陷通知群）" value={name} onChange={(event) => setName(event.target.value)} />
          <Input
            placeholder="粘贴 webhook 地址（https://qyapi.weixin.qq.com/...）"
            value={webhookUrl}
            onChange={(event) => setWebhookUrl(event.target.value)}
          />
          <Select
            allowClear
            mode="multiple"
            placeholder="通知项目（多选；留空 = 全部项目）"
            value={projectIds}
            optionFilterProp="label"
            onChange={(next) => setProjectIds(next || undefined)}
            options={projectOptions}
          />
          <Button type="primary" loading={creating} onClick={() => void createRobot()}>添加</Button>
        </div>
      </section>

      <section className="bot-block">
        <div className="ai-config-group-head">
          <span className="ai-config-group-title">机器人列表</span>
          <Space size={8}>
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadRobots()}>刷新</Button>
            <Button size="small" icon={<SyncOutlined />} loading={dispatching} onClick={() => void dispatchNow()}>立即派发</Button>
          </Space>
        </div>
        <ResizableTable
          rowKey="id"
          size="small"
          dataSource={robots}
          columns={[
            { title: '备注名', dataIndex: 'name', width: 160, render: (value: string, row: any) => value || `机器人 ${row.id}` },
            { title: 'webhook', dataIndex: 'webhook_url', width: 140, render: (value: string) => <Tag>{webhookTail(value)}</Tag> },
            { title: '通知范围', key: 'scope', width: 160, render: (_: unknown, row: any) => (row.scope === 'all' ? '全部项目' : row.scope === 'multi' ? row.multi_names || '多个项目' : row.project_name || '') },
            { title: '通知推送', dataIndex: 'enabled', width: 110, render: (value: number, row: any) => <Switch size="small" checked={value === 1} onChange={(checked) => void patchRobot(row.id, { enabled: checked })} /> },
            {
              title: '操作',
              key: 'actions',
              width: 150,
              render: (_: unknown, row: any) => (
                <Space size={4}>
                  <Button size="small" icon={<SendOutlined />} loading={testingId === row.id} onClick={() => void testSend(row)}>测试</Button>
                  <Button size="small" danger onClick={() => void deleteRobot(row)}>删除</Button>
                </Space>
              ),
            },
          ]}
          pagination={false}
        />
      </section>
    </div>
  );
}
