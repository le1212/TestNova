/** 开放 API 密钥管理：项目维度 key 列表 + 新建（明文只回显一次）+ 吊销。 */
import { useEffect, useState } from 'react';
import { Alert, App as AntApp, Button, Form, Input, Modal, Popconfirm, Table, Tag } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useStore } from '../../../entities/session';
import { copyText } from '../../../shared/lib/clipboard';
import { createApiKey, deleteApiKey, listApiKeys } from '../../../entities/settings';
import { errorText } from '../../../shared/lib/errorText';

interface ApiKeyView { id: number; name: string; key_prefix: string; last_used_at: string | null; created_at: string; revoked_at: string | null }

/** 开放 API 密钥管理（二期 CI 触发凭据）：项目维度 key 列表 + 新建（明文只回显一次）+ 吊销。 */
export function OpenApiKeysSection() {
  const { message } = AntApp.useApp();
  const project = useStore((s) => s.project);
  const [keys, setKeys] = useState<ApiKeyView[]>([]);
  const [loading, setLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [saving, setSaving] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = async () => {
    if (!project?.id) { setKeys([]); return; }
    setLoading(true);
    try {
      const { data } = await listApiKeys(project.id);
      setKeys(Array.isArray(data) ? data : []);
    } catch {
      setKeys([]);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [project?.id]);

  const create = async () => {
    if (!project?.id || !createName.trim()) { message.warning('请填写密钥名称'); return; }
    setSaving(true);
    try {
      const { data } = await createApiKey(project.id, createName.trim());
      setCreatedKey((data as { key: string }).key);
      setCreateName('');
      message.success('密钥已创建');
      void load();
    } catch (error: any) {
      message.error(errorText(error, '创建失败'));
    } finally {
      setSaving(false);
    }
  };

  const revoke = async (id: number) => {
    if (!project?.id) return;
    try {
      await deleteApiKey(id, project.id);
      message.success('密钥已吊销');
      void load();
    } catch (error: any) {
      message.error(errorText(error, '吊销失败'));
    }
  };

  const copyKey = async () => {
    if (!createdKey) return;
    try {
      await copyText(createdKey);
      setCopied(true);
    } catch {
      message.warning('复制失败，请手动选择文本复制');
    }
  };

  return (
    <section className="ai-config-group">
      <div className="ai-config-group-head">
        <span className="ai-config-group-title">开放 API 密钥</span>
        <Button icon={<PlusOutlined />} onClick={() => { setCreateOpen(true); setCreatedKey(null); setCopied(false); }}>新建密钥</Button>
      </div>
      {!project?.id && <div className="muted" style={{ padding: '12px 0' }}>选择项目后管理该项目的开放 API 密钥。</div>}
      {project?.id && (
        <Table
          size="small"
          rowKey="id"
          loading={loading}
          pagination={false}
          dataSource={keys}
          locale={{ emptyText: '尚未创建密钥。创建后可在 CI（Jenkins/GitLab CI）中以 X-API-Key 头调用开放接口触发场景执行。' }}
          columns={[
            { title: '名称', dataIndex: 'name', render: (value: string, row: ApiKeyView) => <span><b>{value}</b> <Tag style={{ marginLeft: 6 }}>{row.key_prefix}…</Tag>{row.revoked_at && <Tag color="red">已吊销</Tag>}</span> },
            { title: '最近使用', dataIndex: 'last_used_at', width: 170, render: (value: string | null) => value || '从未使用' },
            { title: '创建时间', dataIndex: 'created_at', width: 170 },
            {
              title: '操作',
              width: 90,
              render: (_: unknown, row: ApiKeyView) => row.revoked_at ? <span className="muted">—</span> : (
                <Popconfirm title={`吊销「${row.name}」？`} description="吊销后所有使用该密钥的 CI 任务立即失败" okText="吊销" okButtonProps={{ danger: true }} onConfirm={() => void revoke(row.id)}>
                  <Button size="small" danger>吊销</Button>
                </Popconfirm>
              ),
            },
          ]}
        />
      )}
      <Modal
        title="新建开放 API 密钥"
        open={createOpen}
        onCancel={() => { setCreateOpen(false); setCreatedKey(null); setCopied(false); }}
        footer={createdKey
          ? <Button type="primary" onClick={() => { setCreateOpen(false); setCreatedKey(null); setCopied(false); }}>我已保存，关闭</Button>
          : <Button type="primary" loading={saving} onClick={() => void create()}>创建密钥</Button>}
        destroyOnHidden
      >
        {createdKey ? (
          <Alert
            type="success"
            showIcon
            message="请立即保存密钥"
            description={
              <div>
                <div style={{ marginBottom: 8 }}>密钥仅在此显示一次，关闭后无法再次查看：</div>
                <Input.Search value={createdKey} readOnly enterButton={copied ? '已复制' : '复制'} onSearch={() => void copyKey()} style={{ marginBottom: 8 }} />
                <div className="muted" style={{ fontSize: 12 }}>CI 调用示例：curl -H "X-API-Key: {createdKey.slice(0, 12)}…" {window.location.origin}/api/openapi/v1/scenarios</div>
              </div>
            }
          />
        ) : (
          <Form layout="vertical">
            <Form.Item label="密钥名称" required extra="建议按用途命名，如「Jenkins 每日回归」「GitLab CI 冒烟」">
              <Input value={createName} onChange={(event) => setCreateName(event.target.value)} placeholder="Jenkins 每日回归" maxLength={100} />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </section>
  );
}

