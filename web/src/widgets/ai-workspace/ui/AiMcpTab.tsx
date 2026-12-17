/** AI 工作台：MCP 服务标签页（外接 MCP + 本系统被接入授权）。 */
import { useEffect, useState } from 'react';
import { Alert, App as AntApp, Button, Empty, Form, Input, List, Popconfirm, Space, Switch, Tag, Upload } from 'antd';
import { CopyOutlined, ImportOutlined, PlusOutlined } from '@ant-design/icons';
import { createMcp, deleteAuthorizedClient, deleteMcp, importMcps, listAiMcpTools, listAuthorizedClients, listMcps, reconnectMcp, testMcp as requestTestMcp, toggleMcp, updateMcp } from '../../../entities/ai';
import { copyText as copyToClipboard } from '../../../shared/lib/clipboard';
import { errorText } from '../../../shared/lib/errorText';
import { DangerConfirm } from '../../../shared/ui';
import McpEditModal from './McpEditModal';

export default function AiMcpTab() {
  const { message } = AntApp.useApp();
  /* ---------- MCP ---------- */
  const [mcps, setMcps] = useState<any[]>([]);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [savingMcp, setSavingMcp] = useState(false);
  const [mcpForm] = Form.useForm();
  const [testing, setTesting] = useState(false);
  const [mcpTools, setMcpTools] = useState<{ server: string; tools: any[]; error?: string }[]>([]);
  /** 本系统对外提供的 MCP 服务地址：AI 客户端填这一个地址即可，凭据走浏览器授权。 */
  const mcpServerUrl = `${window.location.origin}/api/mcp-server`;

  const copyMcpServerUrl = async () => {
    try {
      await copyToClipboard(mcpServerUrl);
      message.success('地址已复制');
    } catch {
      message.error('复制失败，请手动选择地址复制');
    }
  };

  /** 已授权接入本系统的 AI 客户端（与下方「外部 MCP 服务」方向相反：这里是别人连进来）。 */
  const [authorizedClients, setAuthorizedClients] = useState<Array<{ client_id: string; client_name: string; expires_at: string; last_used_at: string | null; call_count: number; scope: 'read' | null }>>([]);

  const loadAuthorizedClients = async () => {
    try {
      const { data } = await listAuthorizedClients();
      setAuthorizedClients(data.clients || []);
    } catch {
      setAuthorizedClients([]);
    }
  };

  const revokeAuthorizedClient = async (clientId: string) => {
    await deleteAuthorizedClient(clientId);
    message.success('已撤销，该客户端需重新授权');
    void loadAuthorizedClients();
  };

  const loadMcps = async () => {
    const { data } = await listMcps();
    setMcps(data);
    try {
      const { data: tools } = await listAiMcpTools();
      setMcpTools(tools);
    } catch {}
  };

  useEffect(() => { loadMcps(); void loadAuthorizedClients(); }, []);

  const testMcp = async () => {
    const values = await mcpForm.validateFields();
    setTesting(true);
    try {
      const { data } = await requestTestMcp({
        url: values.url,
        headers: parseHeaders(values.headers),
        env: parseHeaders(values.env),
        name: values.name,
        transport_type: values.transport_type,
        command: values.command,
        args: values.args,
      });
      message.success(`连接成功，发现 ${data.tools.length} 个工具`);
    } catch (error: any) {
      // 「测试连接」的失败原因必须可见：全局拦截器只弹通用文案，这里透传服务端原因
      message.error(errorText(error, '连接失败，请检查地址、认证头与环境变量'));
    } finally {
      setTesting(false);
    }
  };

  const parseHeaders = (s?: string): Record<string, string> => {
    const out: Record<string, string> = {};
    (s || '').split('\n').forEach((line) => {
      const i = line.indexOf(':');
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    });
    return out;
  };

  const saveMcp = async () => {
    if (savingMcp) return;
    const values = await mcpForm.validateFields();
    setSavingMcp(true);
    try {
    const headers = parseHeaders(values.headers);
    const env = parseHeaders(values.env);
    if (values.id) {
      await updateMcp(values.id, { ...values, headers, env });
    } else {
      await createMcp({ ...values, headers, env });
    }
    message.success('已保存');
    setMcpOpen(false);
    mcpForm.resetFields();
    loadMcps();
    } finally {
      setSavingMcp(false);
    }
  };


  const importMcpConfig = async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const { data } = await importMcps(form);
    message.success(`已导入 ${data.imported?.length || 0} 个 MCP 服务`);
    loadMcps();
    return false;
  };



  return (
    <>
<div className="ai-tab-body">
                <div className="ai-tab-header">
                  <Space style={{ marginInlineStart: 'auto' }}>
                    <Upload accept=".json,.mcp.json" showUploadList={false} beforeUpload={importMcpConfig}>
                      <Button icon={<ImportOutlined />}>导入 MCP 配置</Button>
                    </Upload>
                    <Button type="primary" icon={<PlusOutlined />} onClick={() => { mcpForm.resetFields(); setMcpOpen(true); }}>添加服务</Button>
                  </Space>
                </div>
                <div className="card-panel" style={{ padding: 16, marginBottom: 16 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 12 }}>
                    <span style={{ fontWeight: 600, color: 'var(--text)' }}>把本系统接入 AI 客户端</span>
                    <Button size="small" icon={<CopyOutlined />} onClick={() => void copyMcpServerUrl()}>复制地址</Button>
                  </div>
                  <Input readOnly value={mcpServerUrl} onFocus={(e) => e.currentTarget.select()} />
                  <ol style={{ margin: '12px 0 0', paddingLeft: 18, fontSize: 12, lineHeight: '22px', color: 'var(--text-2)' }}>
                    <li>在 AI 客户端的「添加 MCP 服务」里填入上面的地址。</li>
                    <li>客户端会打开浏览器授权页；未登录先登录，已登录点「允许授权」。</li>
                    <li>页面提示「授权成功」后回到客户端，工具列表自动出现。</li>
                  </ol>
                </div>
                <div className="card-panel" style={{ padding: 16, marginBottom: 16 }}>
                  <div style={{ fontWeight: 600, color: 'var(--text)', marginBottom: 12 }}>已授权的 AI 客户端</div>
                  {!authorizedClients.length ? (
                    <Empty description="还没有 AI 客户端接入" style={{ padding: 20 }} />
                  ) : (
                    <List
                      size="small"
                      dataSource={authorizedClients}
                      renderItem={(client) => (
                        <List.Item
                          actions={[
                            <Popconfirm
                              key="revoke"
                              title="撤销该客户端的授权？"
                              description="撤销后客户端需重新授权才能访问。"
                              onConfirm={() => void revokeAuthorizedClient(client.client_id)}
                            >
                              <Button size="small" type="link" danger>撤销</Button>
                            </Popconfirm>,
                          ]}
                        >
                          <div style={{ display: 'flex', flex: 1, alignItems: 'center', gap: 12, minWidth: 0 }}>
                            <span style={{ fontWeight: 500, color: 'var(--text)' }}>{client.client_name}</span>
                            {client.scope === 'read' && (
                              <Tag color="blue" style={{ marginRight: 0 }}>只读授权</Tag>
                            )}
                            <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
                              {`有效期至 ${String(client.expires_at).slice(0, 10)} · ${client.last_used_at ? `最后使用 ${String(client.last_used_at).slice(0, 16).replace('T', ' ')}` : '从未使用'} · ${client.call_count} 次调用`}
                            </span>
                          </div>
                        </List.Item>
                      )}
                    />
                  )}
                </div>
                <div className="card-panel" style={{ padding: 16, marginBottom: 16 }}>
                  {!mcps.length ? (
                    <Empty description="还没有连接外部 MCP 服务" style={{ padding: 30 }} />
                  ) : (
                    <List
                      dataSource={mcps}
                      renderItem={(m: any) => (
                        <List.Item
                          actions={[
                            <Switch key="sw" size="small" checked={Boolean(m.enabled)}
                              onChange={async (v) => { await toggleMcp(m.id, v); loadMcps(); }} />,
                            <Button key="e" size="small" type="link" onClick={() => {
                              mcpForm.setFieldsValue({ ...m, headers: Object.entries(JSON.parse(m.headers || '{}')).map(([k, v]) => `${k}: ${v}`).join('\n'), env: Object.entries(JSON.parse(m.env || '{}')).map(([k, v]) => `${k}: ${v}`).join('\n') });
                              setMcpOpen(true);
                            }}>编辑</Button>,
                            <Button key="r" size="small" type="link" onClick={async () => { await reconnectMcp(m.id); loadMcps(); }}>重连</Button>,
                            <DangerConfirm key="d" title="删除该 MCP 服务？" onConfirm={async () => { await deleteMcp(m.id); loadMcps(); }}>
                              <Button size="small" type="link" danger>删除</Button>
                            </DangerConfirm>,
                          ]}
                        >
                          <List.Item.Meta
                            title={<Space><b>{m.name}</b><span className="mono muted" style={{ fontSize: 12 }}>{m.url}</span></Space>}
                            description={
                              <div>
                                状态：{m.enabled ? <Tag color={m.connection_status === 'error' ? 'red' : 'green'}>{m.connection_status === 'error' ? '连接异常' : '已启用'}</Tag> : <Tag>已停用</Tag>}
                                {mcpTools.find((t) => t.server === m.name) && (
                                  <span className="muted" style={{ fontSize: 12 }}>
                                    已连接工具：{(mcpTools.find((t) => t.server === m.name)?.tools || []).map((t) => t.name).join('、') || '（无工具）'}
                                  </span>
                                )}
                                {mcpTools.find((t) => t.server === m.name && t.error) && (
                                  <span style={{ color: '#c0392b', fontSize: 12 }}>连接异常：{mcpTools.find((t) => t.server === m.name)?.error}</span>
                                )}
                              </div>
                            }
                          />
                        </List.Item>
                      )}
                    />
                  )}
                </div>
                <Alert type="info" showIcon message="AI 助手对话时，会自动将已启用的 MCP 工具注入模型工具调用；工具名与参数结构由服务端工具列表决定。" />
              </div>
<McpEditModal
        open={mcpOpen}
        saving={savingMcp}
        testing={testing}
        form={mcpForm}
        onClose={() => setMcpOpen(false)}
        onSave={saveMcp}
        onTest={testMcp}
      />
    </>
  );
}
