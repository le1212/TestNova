/**
 * 禅道双向同步抽屉（P2，对标 MeterSphere「服务集成 + 同步缺陷」按钮）：
 * - 连接配置：地址/应用代号/密钥/产品 ID（key 只写不读，回显掩码占位）；
 * - 测试连接：拉一次 Bug 验证三件套；
 * - 手动同步：拉取（禅道→本系统）与推送（本系统→禅道），完成后展示计数。
 */
import { useEffect, useState } from 'react';
import { Alert, App as AntApp, Button, Drawer, Form, Input, InputNumber, Space, Spin, Tag } from 'antd';
import { ApiOutlined, CloudDownloadOutlined, CloudUploadOutlined } from '@ant-design/icons';
import { fetchZentaoConnection, saveZentaoConnection, testZentaoConnection, syncZentao } from '../api/zentaoClient';
import { errorText } from '../../../shared/lib/errorText';

interface ConnectionView {
  id: number;
  base_url: string;
  api_code: string;
  product_id: number;
  enabled: boolean;
  last_synced_at: string | null;
  last_sync_status: string;
  last_error: string | null;
}

interface SyncResult { pulled: number; created: number; updated: number; pushed: number; skipped: number; error: string | null }

export default function ZentaoSyncDrawer({ open, projectId, onClose, onSynced }: {
  open: boolean;
  projectId: number | null;
  onClose: () => void;
  onSynced: () => void;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [connection, setConnection] = useState<ConnectionView | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [syncing, setSyncing] = useState<'pull' | 'push' | null>(null);
  const [lastResult, setLastResult] = useState<SyncResult | null>(null);

  const loadConnection = () => {
    if (!projectId) return;
    setLoading(true);
    fetchZentaoConnection(projectId)
      .then((data: ConnectionView | null) => {
        setConnection(data);
        if (data) form.setFieldsValue({ base_url: data.base_url, api_code: data.api_code, product_id: data.product_id, api_key: undefined });
      })
      .catch(() => setConnection(null))
      .finally(() => setLoading(false));
  };
  useEffect(() => { if (open) { loadConnection(); setTestResult(null); setLastResult(null); } }, [open, projectId]);

  const save = async () => {
    if (!projectId) return;
    try {
      const values = await form.validateFields();
      setSaving(true);
      await saveZentaoConnection(projectId, values);
      message.success('禅道连接已保存');
      loadConnection();
    } catch (error: any) {
      if (error?.errorFields) return;
      message.error(errorText(error, '保存失败'));
    } finally { setSaving(false); }
  };

  const test = async () => {
    if (!projectId) return;
    setTesting(true);
    setTestResult(null);
    try {
      const data = await testZentaoConnection(projectId);
      setTestResult(data);
    } catch (error: any) {
      setTestResult({ ok: false, message: errorText(error, '测试失败') });
    } finally { setTesting(false); }
  };

  const runSync = async (direction: 'pull' | 'push') => {
    if (!projectId) return;
    setSyncing(direction);
    try {
      // 禅道全量同步（拉取+推送外发），外部系统往返多轮，放宽默认 30s
      const data = await syncZentao(direction, projectId);
      setLastResult(data);
      if (data.error) message.warning(`同步完成但有部分失败：${data.error}`);
      else message.success(direction === 'pull' ? `拉取完成：新建 ${data.created}，更新 ${data.updated}` : `推送完成：外发 ${data.pushed} 条`);
      onSynced();
      loadConnection();
    } catch (error: any) {
      message.error(errorText(error, '同步失败'));
    } finally { setSyncing(null); }
  };

  const statusTag = () => {
    if (!connection) return null;
    if (connection.last_sync_status === 'ok') return <Tag color="success">上次同步成功</Tag>;
    if (connection.last_sync_status === 'error') return <Tag color="error">上次同步失败</Tag>;
    if (connection.last_sync_status === 'partial') return <Tag color="warning">部分成功</Tag>;
    return <Tag>未同步过</Tag>;
  };

  return (
    <Drawer title="禅道双向同步" width={520} open={open} onClose={onClose} destroyOnClose>
      {loading ? <div style={{ padding: '48px 0', textAlign: 'center' }}><Spin /></div> : (
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <Form form={form} layout="vertical">
            <Form.Item name="base_url" label="禅道地址" rules={[{ required: true, message: '请输入禅道地址' }]} extra="如 https://zentao.example.com，需先在禅道「后台-二次开发-接入禅道」创建应用">
              <Input placeholder="https://zentao.example.com" />
            </Form.Item>
            <Form.Item name="api_code" label="应用代号" rules={[{ required: true, message: '请输入应用代号' }]}>
              <Input placeholder="应用创建时填写的代号" />
            </Form.Item>
            <Form.Item name="api_key" label="应用密钥" rules={connection ? [] : [{ required: true, message: '请输入应用密钥' }]} extra={connection ? '已保存（出于安全不回显，重新填写即覆盖）' : '应用创建时系统生成的密钥'}>
              <Input.Password placeholder={connection ? '••••••••' : '密钥'} autoComplete="new-password" />
            </Form.Item>
            <Form.Item name="product_id" label="产品 ID" rules={[{ required: true, message: '请输入产品 ID' }]} extra="禅道产品详情页地址中的数字">
              <InputNumber min={1} style={{ width: '100%' }} placeholder="如 1" />
            </Form.Item>
          </Form>
          <Space wrap>
            <Button type="primary" loading={saving} onClick={() => void save()}>保存连接</Button>
            <Button icon={<ApiOutlined />} loading={testing} disabled={!connection} onClick={() => void test()}>测试连接</Button>
          </Space>
          {testResult && <Alert type={testResult.ok ? 'success' : 'error'} showIcon message={testResult.message} />}
          {connection && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {statusTag()}
                {connection.last_synced_at && <span className="muted" style={{ fontSize: 12 }}>上次同步 {connection.last_synced_at}</span>}
              </div>
              {connection.last_error && <Alert type="error" showIcon message="上次同步失败" description={connection.last_error} />}
              <Space wrap>
                <Button icon={<CloudDownloadOutlined />} loading={syncing === 'pull'} onClick={() => void runSync('pull')}>从禅道拉取</Button>
                <Button icon={<CloudUploadOutlined />} loading={syncing === 'push'} onClick={() => void runSync('push')}>推送到禅道</Button>
              </Space>
              <Alert type="info" showIcon message="拉取会把禅道 Bug 同步为本系统缺陷（同标题跳过防重复）；推送会把本系统未带禅道编号的缺陷外发到禅道。只同步必要字段，双向以手动触发为准。" />
              {lastResult && (
                <Alert
                  type={lastResult.error ? 'warning' : 'success'}
                  showIcon
                  message={`拉取 ${lastResult.pulled} / 新建 ${lastResult.created} / 更新 ${lastResult.updated} / 推送 ${lastResult.pushed} / 跳过 ${lastResult.skipped}`}
                  description={lastResult.error || undefined}
                />
              )}
            </>
          )}
        </Space>
      )}
    </Drawer>
  );
}
