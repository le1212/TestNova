/** 系统设置：标签页装配。 */
import dayjs from 'dayjs';
import { Tabs, Space, Form, Input, Button, Modal, Select, Alert, InputNumber, Switch, Tag, TimePicker } from 'antd';
import { PlusOutlined, DownloadOutlined, KeyOutlined, RocketOutlined, DatabaseOutlined, FileProtectOutlined, SyncOutlined, UserOutlined, TeamOutlined, SafetyCertificateOutlined, DeploymentUnitOutlined, BoldOutlined, WindowsOutlined, PictureOutlined, ScheduleOutlined, BellOutlined } from '@ant-design/icons';
import { PageFrame, ResizableTable, DangerConfirm } from '../../../shared/ui';
import { FeishuBotPanel } from '../../../features/feishu-bot';
import { WeComBotPanel } from '../../../features/wecom-bot';
import { useSystemSettings } from '../model/useSystemSettings';
import { SettingsAuditTab } from './SettingsAuditTab';
import { JOB_STATUS_LABEL, formatTokens } from '../model/useSystemSettings';
export default function SettingsTabs() {
  const { aiForm, digestForm, roleForm, memberForm, userForm, resetForm, ragStatus, ragLoading, aiUsage, digestProjects, digestSaving, digestSending, notificationRetention, setNotificationRetention, notificationSaving, notificationSettingsReady, users, roles, permissions, projectMembers, memberRoles, assignableUsers, membersManageable, roleOpen, setRoleOpen, memberOpen, setMemberOpen, userOpen, setUserOpen, resetTarget, setResetTarget, attachStats, backups, backupLoading, jsonBackupLoading, restoreLoading, auditLogs, auditTotal, auditPage, setAuditPage, auditFilter, setAuditFilter, automationSettings, sessions, setAuditPanel, auditScrollY, aiSaving, figmaInfo, figmaPat, setFigmaPat, figmaSaving, figmaTesting, figmaTestResult, user, project, isAdmin, embeddingBaseUrl, chatService, vectorService, restoreInput, formatSize, saveNotificationSettings, saveDigest, sendDigestNow, loadBackups, onBackupNow, onDownloadBackup, onDeleteBackup, loadAuditLogs, createRole, toggleUserStatus, deleteUser, saveProjectMember, removeProjectMember, loadAutomationSettings, saveAutomationSettings, deleteSession, saveAi, saveFigma, testFigma, rebuildRag, createUser, resetUserPassword, onBackup, onRestore } = useSystemSettings();
  if (!isAdmin) return <PageFrame title="无权访问"><div /></PageFrame>;

  return (
    <PageFrame className="settings-page" title="系统设置">

      <Tabs className="settings-tabs"
        tabPosition="left"
        onChange={(key) => {
          if (key === 'audit') loadAuditLogs(1, auditFilter);
          if (key === 'backup') loadBackups();
          if (key === 'automation') void loadAutomationSettings();
        }}
        items={[
          {
            key: 'ai',
            label: <Space><RocketOutlined />AI 配置</Space>,
            children: (
              <div className="card-panel settings-panel settings-ai-panel">
                <div className="ai-service-cards">
                  <div className={`ai-service-card ${chatService.ok ? 'is-ok' : 'is-off'}`}>
                    <span className="ai-service-dot" />
                    <div className="ai-service-body">
                      <div className="ai-service-eyebrow">对话服务</div>
                      <div className="ai-service-name">{chatService.name}</div>
                      <div className="ai-service-host">{chatService.host}</div>
                    </div>
                    <span className="ai-service-state">{chatService.ok ? '已连接' : '未配置'}</span>
                  </div>
                  <div className={`ai-service-card ${vectorService.cls}`}>
                    <span className="ai-service-dot" />
                    <div className="ai-service-body">
                      <div className="ai-service-eyebrow">向量服务<Tag style={{ marginInlineStart: 6 }}>{embeddingBaseUrl ? '独立服务' : '跟随主服务'}</Tag></div>
                      <div className="ai-service-name">{vectorService.name}</div>
                      <div className="ai-service-host">{vectorService.host}</div>
                    </div>
                    <span className="ai-service-state">{vectorService.state}</span>
                  </div>
                </div>
                <Form form={aiForm} layout="vertical" onFinish={saveAi}>
                  <section className="ai-config-group">
                    <div className="ai-config-group-head"><span className="ai-config-group-title">对话模型</span></div>
                    <div className="settings-form-grid">
                      <Form.Item name="base_url" label="服务地址" extra="兼容 OpenAI 协议的接口地址">
                        <Input placeholder="https://api.openai.com/v1" />
                      </Form.Item>
                      <Form.Item name="api_key" label="访问密钥" extra="已配置时留空表示保持原密钥；密钥不会随项目文件导出">
                        <Input.Password placeholder="留空保持当前密钥" prefix={<KeyOutlined />} />
                      </Form.Item>
                      <Form.Item name="model" label="主模型">
                        <Input placeholder="gpt-4o-mini / deepseek-chat / qwen-max 等" />
                      </Form.Item>
                      <Form.Item name="temperature" label="温度">
                        <InputNumber min={0} max={2} step={0.1} style={{ width: '100%' }} />
                      </Form.Item>
                    </div>
                  </section>
                  <section className="ai-config-group">
                    <div className="ai-config-group-head"><span className="ai-config-group-title">并发与限流</span></div>
                    <div className="settings-form-grid">
                      <Form.Item name="interactive_concurrency" label="对话并发"
                        extra="同时在跑的对话请求数；调高前请确认供应商配额">
                        <InputNumber min={1} max={20} precision={0} style={{ width: '100%' }} />
                      </Form.Item>
                      <Form.Item name="batch_concurrency" label="后台任务并发"
                        extra="测试点提取、用例生成等批量任务共享的并发数">
                        <InputNumber min={1} max={20} precision={0} style={{ width: '100%' }} />
                      </Form.Item>
                      <Form.Item name="rpm_limit" label="每分钟请求上限"
                        extra="0 表示不限制；按供应商 RPM 配额填写，超出后请求会排队等待">
                        <InputNumber min={0} max={10000} precision={0} style={{ width: '100%' }} />
                      </Form.Item>
                      <Form.Item name="tpm_limit" label="每分钟 Token 上限"
                        extra="0 表示不限制；按供应商 TPM 配额填写，按请求估算值计数">
                        <InputNumber min={0} max={10000000} step={1000} precision={0} style={{ width: '100%' }} />
                      </Form.Item>
                    </div>
                  </section>
                  <section className="ai-config-group">
                    <div className="ai-config-group-head"><span className="ai-config-group-title">向量服务</span></div>
                    <div className="settings-form-grid">
                      <Form.Item name="embedding_base_url" label="向量服务地址" extra="主服务商不提供 Embedding 接口时单独指定；留空跟随主服务地址">
                        <Input placeholder="https://api.siliconflow.cn/v1" />
                      </Form.Item>
                      <Form.Item name="embedding_api_key" label="向量密钥" extra="留空跟随主服务密钥；已配置时清空并保存表示恢复跟随主服务">
                        <Input.Password placeholder="留空跟随主服务密钥" prefix={<KeyOutlined />} />
                      </Form.Item>
                      <Form.Item name="embedding_model" label="向量模型" className="ai-field-wide" extra="留空时仅关键词检索；优先长输入上限的模型（如 BAAI/bge-m3），512 token 上限的模型会截断超长分块">
                        <Input placeholder="BAAI/bge-m3 / text-embedding-3-small" />
                      </Form.Item>
                    </div>
                  </section>
                  <section className="ai-config-group">
                    <div className="ai-config-group-head"><span className="ai-config-group-title">安全与能力</span></div>
                    <Form.Item name="allow_shell" label="允许 AI 使用本地能力（命令 / 脚本 / 文件 / 后台任务）" valuePropName="checked"
                      style={{ marginBottom: 12 }}>
                      <Switch checkedChildren="已开启" unCheckedChildren="已关闭" />
                    </Form.Item>
                    <Form.Item name="vision_enabled" label="启用图片理解（视觉）" valuePropName="checked"
                      extra="允许在工作台与页面助手中粘贴、拖拽或上传图片；所用主模型需支持视觉输入，关闭后带图对话会被拒绝"
                      style={{ marginBottom: 12 }}>
                      <Switch checkedChildren="已开启" unCheckedChildren="已关闭" />
                    </Form.Item>
                    <Form.Item name="decision_min_confidence" label="质量评审最低置信度"
                      extra="缺陷质检、需求点可测性、用例可执行性与失败分流的判定把握低于此值时，一律降级为「需人工判断」（0~1）"
                      style={{ marginBottom: 12 }}>
                      <InputNumber min={0} max={1} step={0.05} style={{ width: '100%' }} />
                    </Form.Item>
                    <Button type="primary" htmlType="submit" loading={aiSaving}>保存配置</Button>
                  </section>
                </Form>
                <CaseGenerationTemplateSection />
                <div className="settings-knowledge-panel">
                  <div className="settings-knowledge-head">
                    <div>
                      <div style={{ fontWeight: 600 }}>项目知识库</div>
                      <div className="muted settings-knowledge-copy">
                        {project ? `${project.name}：需求原文、需求点与测试用例会分块索引，助手回答会携带相关资料。` : '请选择项目后查看知识库状态。'}
                      </div>
                    </div>
                    {project && <Space>
                      <Button icon={<SyncOutlined />} loading={ragLoading} onClick={() => rebuildRag(false)}>增量索引</Button>
                      <Button danger loading={ragLoading} onClick={() => rebuildRag(true)}>强制重建</Button>
                    </Space>}
                  </div>
                  {ragStatus && (() => {
                    const { total = 0, ready = 0, pending = 0, failed = 0 } = ragStatus.chunks || {};
                    const pct = total ? Math.round((ready / total) * 100) : 0;
                    const seg = (n: number) => ({ width: `${total ? (n / total) * 100 : 0}%` });
                    return (
                      <div className="rag-pipeline">
                        <div className="rag-pipeline-bar" role="img" aria-label={`向量就绪率 ${pct}%`}>
                          <span className="seg is-ready" style={seg(ready)} />
                          <span className="seg is-pending" style={seg(pending)} />
                          <span className="seg is-error" style={seg(failed)} />
                        </div>
                        <div className="rag-stat-tiles">
                          <div className="rag-stat-tile"><b>{total}</b><span>文本块</span></div>
                          <div className={`rag-stat-tile${ready > 0 ? ' is-ready' : ''}`}><b>{ready}</b><span>向量就绪</span></div>
                          <div className={`rag-stat-tile${pending > 0 ? ' is-pending' : ''}`}><b>{pending}</b><span>待处理</span></div>
                          <div className={`rag-stat-tile${failed > 0 ? ' is-error' : ''}`}><b>{failed}</b><span>失败</span></div>
                          <div className="rag-stat-tile"><b>{pct}%</b><span>就绪率</span></div>
                        </div>
                        <div className="rag-job-line">
                          <Tag>{ragStatus.model || '关键词检索'}</Tag>
                          {ragStatus.job
                            ? <span>索引任务 #{ragStatus.job.id} · {ragStatus.job.completed}/{ragStatus.job.total} · {JOB_STATUS_LABEL[ragStatus.job.status] || '处理中'}{ragStatus.job.error ? ` · ${ragStatus.job.error}` : ''}</span>
                            : <span>暂无索引任务，保存用例或需求时自动更新</span>}
                        </div>
                      </div>
                    );
                  })()}
                </div>
                <div className="settings-knowledge-panel">
                  <div className="settings-knowledge-head">
                    <div>
                      <div style={{ fontWeight: 600 }}>模型用量（近 7 天）</div>
                      <div className="muted settings-knowledge-copy">
                        每次模型调用成功后记账；供应商未返回用量时按本地估算统计，并在右侧标注估算次数。
                      </div>
                    </div>
                    <Tag>
                      {!aiUsage?.totals?.calls ? '暂无调用' : aiUsage.totals.estimated_calls ? `估算 ${aiUsage.totals.estimated_calls} 次` : '均为供应商精确值'}
                    </Tag>
                  </div>
                  {aiUsage ? (
                    <>
                      <div className="rag-stat-tiles">
                        <div className="rag-stat-tile"><b>{formatTokens(aiUsage.totals?.calls)}</b><span>调用次数</span></div>
                        <div className="rag-stat-tile"><b>{formatTokens(aiUsage.totals?.prompt_tokens)}</b><span>输入 tokens</span></div>
                        <div className="rag-stat-tile"><b>{formatTokens(aiUsage.totals?.completion_tokens)}</b><span>输出 tokens</span></div>
                        <div className="rag-stat-tile"><b>{formatTokens(aiUsage.totals?.total_tokens)}</b><span>合计 tokens</span></div>
                        <div className="rag-stat-tile"><b>{formatTokens(aiUsage.totals?.estimated_calls)}</b><span>估算次数</span></div>
                      </div>
                      {aiUsage.by_model?.length > 0 && (
                        <div className="rag-job-line" style={{ flexWrap: 'wrap' }}>
                          {aiUsage.by_model.map((item: any) => (
                            <Tag key={item.model}>{item.model || '未知模型'} · {formatTokens(item.total_tokens)} tokens</Tag>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="muted" style={{ marginTop: 12, fontSize: 12 }}>暂无用量数据</div>
                  )}
                </div>
              </div>
            ),
          },
          {
            key: 'digest',
            label: <Space><ScheduleOutlined />质量摘要</Space>,
            children: (
              <div className="card-panel settings-panel settings-ai-panel">
                <Form form={digestForm} layout="vertical" onFinish={saveDigest}>
                  <section className="ai-config-group">
                    <div className="ai-config-group-head"><span className="ai-config-group-title">每日质量摘要</span></div>
                    <div className="settings-form-grid">
                      <Form.Item name="enabled" label="每日推送" valuePropName="checked">
                        <Switch />
                      </Form.Item>
                      <Form.Item name="time" label="推送时间" extra="24 小时制，按服务器本地时区">
                        <TimePicker format="HH:mm" minuteStep={5} style={{ width: '100%' }} />
                      </Form.Item>
                      <Form.Item name="project_ids" label="项目范围" extra="留空表示全部项目；每个项目分别生成摘要发给该项目成员">
                        <Select mode="multiple" allowClear placeholder="全部项目" options={digestProjects} />
                      </Form.Item>
                    </div>
                    <div style={{ fontSize: 12, lineHeight: '20px', color: 'var(--text-2)' }}>
                      摘要内容：执行中的轮次与进度、近 24 小时失败/阻塞数、未闭环缺陷分级、需求点覆盖率。
                      站内通知会同步到已绑定的企业微信 / 飞书群机器人。
                    </div>
                  </section>
                  <Space>
                    <Button type="primary" htmlType="submit" loading={digestSaving}>保存设置</Button>
                    <Button loading={digestSending} onClick={() => void sendDigestNow()}>立即推送一次</Button>
                  </Space>
                </Form>
              </div>
            ),
          },
          ...(notificationSettingsReady
            ? [{
                key: 'notifications',
                label: <Space><BellOutlined />通知设置</Space>,
                children: (
                  <div className="card-panel settings-panel settings-ai-panel">
                    <section className="ai-config-group">
                      <div className="ai-config-group-head"><span className="ai-config-group-title">已读通知留存</span></div>
                      <Form layout="vertical" onFinish={() => void saveNotificationSettings()}>
                        <Form.Item
                          label="保留天数"
                          extra="仅清理已读通知，未读通知永不自动删除；0 表示不自动清理。"
                        >
                          <InputNumber
                            min={0}
                            max={3650}
                            precision={0}
                            addonAfter="天"
                            value={notificationRetention}
                            onChange={(value) => setNotificationRetention(Number(value ?? 0))}
                          />
                        </Form.Item>
                        <div style={{ marginBottom: 16, fontSize: 12, lineHeight: '20px', color: 'var(--text-2)' }}>
                          成员个人的实时弹窗、免打扰类型与项目，在通知中心右上角「通知偏好」中设置。
                        </div>
                        <Button type="primary" htmlType="submit" loading={notificationSaving}>保存设置</Button>
                      </Form>
                    </section>
                    <NotificationTemplatesSection />
                  </div>
                ),
              }]
            : []),
          ...(isAdmin
            ? [{
                key: 'openapi',
                label: <Space><KeyOutlined />开放 API</Space>,
                children: (
                  <div className="card-panel settings-panel settings-ai-panel">
                    <OpenApiKeysSection />
                  </div>
                ),
              }]
            : []),
          ...(isAdmin
            ? [{
                key: 'figma',
                label: <Space><PictureOutlined />Figma 集成</Space>,
                children: (
                  <div className="card-panel settings-panel settings-ai-panel">
                    <div className="ai-service-cards" style={{ marginBottom: 24 }}>
                      <div className={`ai-service-card ${figmaInfo?.pat_configured ? 'is-ok' : 'is-off'}`}>
                        <span className="ai-service-dot" />
                        <div className="ai-service-body">
                          <div className="ai-service-eyebrow">Figma 连接</div>
                          <div className="ai-service-name">{figmaInfo?.pat_configured ? `已配置（${figmaInfo.pat_hint}）` : '未配置令牌'}</div>
                          <div className="ai-service-host">用于原型库的「Figma 导入」与「同步」</div>
                        </div>
                        <span className="ai-service-state">{figmaInfo?.pat_configured ? '已就绪' : '未配置'}</span>
                      </div>
                    </div>
                    <section className="ai-config-group">
                      <div className="ai-config-group-head"><span className="ai-config-group-title">访问令牌（PAT）</span></div>
                      <div style={{ fontSize: 12, lineHeight: '20px', color: 'var(--text-3)', marginBottom: 12 }}>
                        在 Figma → Settings → Security → Personal access tokens 生成后粘贴到此处。
                        令牌仅存本地数据库，不随项目文件导出；清空并保存即清除。
                      </div>
                      <div style={{ display: 'flex', gap: 8, maxWidth: 480 }}>
                        <Input.Password
                          placeholder={figmaInfo?.pat_configured ? `已配置（${figmaInfo.pat_hint}），留空表示保持原令牌` : 'figd_…'}
                          value={figmaPat}
                          onChange={(e) => setFigmaPat(e.target.value)}
                          prefix={<KeyOutlined />}
                          autoComplete="new-password"
                          style={{ flex: 1 }}
                        />
                        <Button type="primary" loading={figmaSaving} onClick={() => void saveFigma()}>保存</Button>
                        <Button icon={<SyncOutlined />} loading={figmaTesting} onClick={() => void testFigma()}>测试连接</Button>
                      </div>
                      {figmaTestResult && (
                        <div style={{ marginTop: 8, fontSize: 12, lineHeight: '20px' }}>
                          {figmaTestResult.ok
                            ? <Tag color="green">连通正常：{figmaTestResult.handle || figmaTestResult.email || '令牌有效'}</Tag>
                            : <Tag color="red">{figmaTestResult.error || '连接失败'}</Tag>}
                        </div>
                      )}
                    </section>
                    <section className="ai-config-group">
                      <div className="ai-config-group-head"><span className="ai-config-group-title">使用说明</span></div>
                      <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: '22px', color: 'var(--text-2)' }}>
                        <li>原型库 → 导入原型 → Figma：粘贴文件链接或文件 key（可选填节点 ID，只导入该节点下的画板）。</li>
                        <li>每个顶层画板导出为一张画板图（单次最多 60 个），导入后与其他来源一样可绑定章节、提取测试点。</li>
                        <li>设计稿更新后，原型卡片上的「同步」按钮会从 Figma 重新导出画板集，绑定按画板名自动迁移。</li>
                        <li>蓝湖 / 摹客等暂无公开稳定 API 的平台不支持此通道，请继续使用 zip / 共享目录导入。</li>
                      </ol>
                    </section>
                  </div>
                ),
              },
              {
                key: 'feishu',
                label: <Space><BoldOutlined />飞书机器人</Space>,
                children: <FeishuBotPanel />,
              }]
            : []),
          ...(isAdmin
            ? [{
                key: 'wecom',
                label: <Space><WindowsOutlined />企业微信机器人</Space>,
                children: <WeComBotPanel />,
              }]
            : []),
          ...(isAdmin
            ? [{
                key: 'users',
                label: <Space><UserOutlined />用户管理</Space>,
                children: (
                  <div className="card-panel settings-panel settings-table-panel">
                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
                      <Button icon={<PlusOutlined />} onClick={() => { userForm.resetFields(); setUserOpen(true); }}>新增用户</Button>
                    </div>
                    <ResizableTable
                      rowKey="id"
                      size="middle"
                      dataSource={users}
                      pagination={false}
                      columns={[
                        { title: '用户名', dataIndex: 'username' },
                        { title: '显示名', dataIndex: 'display_name' },
                        {
                          title: '角色', dataIndex: 'role', width: 110,
                          render: (v: string) => ({ admin: '管理员', member: '成员', readonly: '只读' }[v] || v),
                        },
                        { title: '状态', dataIndex: 'status', width: 90, render: (v: string) => <Tag color={v === 'disabled' ? 'default' : 'green'}>{v === 'disabled' ? '已禁用' : '正常'}</Tag> },
                        { title: '项目数', dataIndex: 'project_count', width: 80 },
                        { title: '创建时间', dataIndex: 'created_at', width: 140, render: (v: string) => v?.slice(0, 16) },
                        { title: '操作', width: 190, render: (_: any, row: any) => row.id === user?.id ? null : (
                          <Space size={0} /* 按钮自带 padding，零间距分组 */>
                            <Button size="small" type="link" onClick={() => void toggleUserStatus(row)}>{row.status === 'disabled' ? '启用' : '禁用'}</Button>
                            <Button size="small" type="link" onClick={() => { resetForm.resetFields(); setResetTarget(row); }}>重置密码</Button>
                            <DangerConfirm
                              title={`删除用户「${row.display_name || row.username}」？`}
                              description="删除后账号立即失效且不可恢复，其个人数据（AI 会话、通知、草稿等）将一并清除；名下有缺陷、执行记录等业务数据时无法删除，请改用「禁用」。"
                              onConfirm={() => void deleteUser(row)}
                            >
                              <Button size="small" type="link" danger>删除</Button>
                            </DangerConfirm>
                          </Space>
                        ) },
                      ]}
                    />
                  </div>
                ),
              }]
            : []),
          ...(isAdmin || membersManageable
            ? [{
                key: 'members',
                label: <Space><TeamOutlined />项目成员</Space>,
                children: (
                  <div className="card-panel settings-panel settings-table-panel">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
                      <span>{project ? `${project.name} 的研发协作成员` : '请先在顶部选择项目'}</span>
                      <Button icon={<PlusOutlined />} disabled={!project} onClick={() => { memberForm.resetFields(); setMemberOpen(true); }}>分配成员</Button>
                    </div>
                    <ResizableTable rowKey={(row: any) => `${row.user_id}-${row.role_id}`} size="middle" dataSource={projectMembers} pagination={false} locale={{ emptyText: project ? '暂无项目成员' : '未选择项目' }} columns={[
                      { title: '账户', dataIndex: 'username' },
                      { title: '显示名', dataIndex: 'display_name' },
                      { title: '角色', dataIndex: 'role_name', render: (v: string) => <Tag color="blue">{v}</Tag> },
                      { title: '状态', dataIndex: 'status', width: 90, render: (v: string) => <Tag color={v === 'active' ? 'green' : 'default'}>{v === 'active' ? '正常' : '已禁用'}</Tag> },
                      { title: '操作', width: 80, render: (_: any, row: any) => <Button size="small" danger type="link" onClick={() => void removeProjectMember(row.user_id)}>移除</Button> },
                    ]} />
                  </div>
                ),
              }]
            : []),
          ...(isAdmin
            ? [{
                key: 'roles',
                label: <Space><SafetyCertificateOutlined />角色与权限</Space>,
                children: (
                  <div className="card-panel settings-panel settings-table-panel">
                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
                      <Button icon={<PlusOutlined />} onClick={() => { roleForm.resetFields(); setRoleOpen(true); }}>新增自定义角色</Button>
                    </div>
                    <ResizableTable rowKey="id" size="middle" dataSource={roles} pagination={false} columns={[
                      { title: '角色', dataIndex: 'name' },
                      { title: '职责说明', dataIndex: 'description', ellipsis: true },
                      { title: '作用域', dataIndex: 'scope', width: 90, render: (v: string) => v === 'project' ? '项目' : v === 'product' ? '产品' : '系统' },
                      { title: '类型', dataIndex: 'is_builtin', width: 90, render: (v: number) => <Tag>{v ? '预置' : '自定义'}</Tag> },
                      { title: '分配人数', dataIndex: 'assignment_count', width: 90 },
                      { title: '状态', dataIndex: 'enabled', width: 80, render: (v: number) => v ? <Tag color="green">启用</Tag> : <Tag>停用</Tag> },
                    ]} />
                    <div className="muted" style={{ marginTop: 12, fontSize: 12 }}>权限目录共 {permissions.length} 项；预置角色不可修改，自定义角色按作用域选择权限。</div>
                  </div>
                ),
              }]
            : []),
          ...(isAdmin
            ? [{
                key: 'automation',
                label: <Space><DeploymentUnitOutlined />自动化设置</Space>,
                children: (
                  <div className="card-panel settings-panel settings-table-panel">
                    {!project ? <Alert type="info" showIcon message="请先选择项目" /> : <>
                      <div className="settings-automation-head"><div><strong>{project.name}</strong></div><Button onClick={() => void loadAutomationSettings()}>刷新</Button></div>
                      <div className="settings-automation-control"><span>失败重试次数</span><Select value={automationSettings.retry_count} options={[0, 1, 2, 3].map((value) => ({ value, label: `${value} 次` }))} onChange={(value) => void saveAutomationSettings({ retry_count: value })} /></div>
                      <div className="settings-automation-control"><span>并行场景数</span><Select value={automationSettings.parallel_workers ?? 1} options={[1, 2, 3, 4].map((value) => ({ value, label: `${value} 路` }))} onChange={(value) => void saveAutomationSettings({ parallel_workers: value })} /></div>
                      <div className="settings-automation-control">
                        <span>默认登录态（会话）</span>
                        <Select
                          allowClear
                          placeholder="不使用登录态"
                          style={{ minWidth: 240 }}
                          value={automationSettings.session_name || undefined}
                          onChange={(value) => void saveAutomationSettings({ session_name: value || '' })}
                          options={sessions.map((session) => ({ value: session.name, label: `${session.name} · ${session.origins_count} 源 · ${String(session.updated_at || '').slice(0, 16)}` }))}
                        />
                      </div>
                      {sessions.length > 0 && (
                        <div className="settings-automation-sessions">
                          {sessions.map((session) => (
                            <div className="settings-automation-session-row" key={session.name}>
                              <span><strong>{session.name}</strong><span className="muted"> · {session.origins_count} 个源 · 更新于 {String(session.updated_at || '').slice(0, 16)}</span></span>
                              <DangerConfirm title={`删除登录态「${session.name}」？`} description="删除后使用该会话的运行将退回无登录态启动；可重新在脚本中 session.save 生成。" onConfirm={() => void deleteSession(session.name)}>
                                <Button type="link" danger size="small">删除</Button>
                              </DangerConfirm>
                            </div>
                          ))}
                          <div className="muted" style={{ fontSize: 12 }}>会话由 Playwright 脚本内 session.save('名称') 生成；设为默认后，运行时场景将以该登录态启动浏览器。</div>
                        </div>
                      )}
                    </>}
                  </div>
                ),
              }]
            : []),
          {
            key: 'backup',
            label: <Space><DatabaseOutlined />数据备份</Space>,
            children: (
              <div className="card-panel settings-panel settings-backup-panel">
                <p className="muted" style={{ fontSize: 13 }}>
                  服务端每 24 小时自动备份数据库与附件，保留最近 7 份；也可手动立即备份。
                </p>
                <p className="muted" style={{ fontSize: 13 }}>
                  JSON 备份用于跨库迁移与可读快照，不含向量索引（派生数据）与运行队列；恢复后配置了 Embedding 服务的项目会自动排队重建索引。
                  需要含向量的完整快照请使用「立即备份」或直接下载数据库备份。
                </p>
                <Space wrap>
                  <Button type="primary" icon={<DatabaseOutlined />} loading={backupLoading} onClick={onBackupNow}>
                    立即备份
                  </Button>
                  <Button icon={<DownloadOutlined />} loading={jsonBackupLoading} onClick={onBackup}>导出 JSON 备份</Button>
                  {isAdmin && <><input ref={restoreInput} type="file" accept="application/json,.json" hidden onChange={onRestore} /><Button icon={<FileProtectOutlined />} loading={restoreLoading} onClick={() => restoreInput.current?.click()}>恢复 JSON 备份</Button></>}
                </Space>
                <div className="muted" style={{ fontSize: 13, marginTop: 12 }}>
                  附件占用：{attachStats ? `${formatSize(attachStats.size)}（${attachStats.count} 个文件）` : '计算中…'}
                </div>
                <ResizableTable
                  size="small"
                  shellStyle={{ marginTop: 'var(--table-block-gap)' }}
                  rowKey="name"
                  dataSource={backups}
                  pagination={false}
                  locale={{ emptyText: '暂无备份' }}
                  columns={[
                    { title: '备份时间', dataIndex: 'time', width: 150 },
                    { title: '大小', dataIndex: 'size', width: 100, render: (v: number) => formatSize(v) },
                    {
                      title: '', width: 130,
                      render: (_: any, r: any) => (
                        <Space size={4}>
                          <Button size="small" icon={<DownloadOutlined />} onClick={() => onDownloadBackup(r.name)}>下载</Button>
                          {isAdmin && (
                            <DangerConfirm title="删除该备份？" onConfirm={() => onDeleteBackup(r.name)}>
                              <Button size="small" danger type="text">删除</Button>
                            </DangerConfirm>
                          )}
                        </Space>
                      ),
                    },
                  ]}
                />
              </div>
            ),
          },
          ...(isAdmin
            ? [{
                key: 'audit',
                label: <Space><FileProtectOutlined />审计日志</Space>,
                children: (
                  <SettingsAuditTab
                    auditLogs={auditLogs}
                    auditTotal={auditTotal}
                    auditPage={auditPage}
                    auditScrollY={auditScrollY}
                    setAuditPage={setAuditPage}
                    setAuditFilter={setAuditFilter}
                    loadAuditLogs={loadAuditLogs}
                    setAuditPanel={setAuditPanel}
                  />
                ),
              }]
            : []),
        ]}
      />

      <Modal title="新增用户" open={userOpen} onCancel={() => setUserOpen(false)} onOk={() => userForm.submit()} destroyOnHidden>
        <Form form={userForm} layout="vertical" onFinish={createUser} style={{ marginTop: 16 }}>
          <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请输入用户名' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="display_name" label="显示名"><Input /></Form.Item>
          <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password />
          </Form.Item>
          <Form.Item name="role" label="角色" initialValue="member">
            <Select options={[{ value: 'member', label: '成员' }, { value: 'readonly', label: '只读' }, { value: 'admin', label: '管理员' }]} />
          </Form.Item>
        </Form>
      </Modal>
      <Modal title={`重置密码${resetTarget ? ` — ${resetTarget.display_name || resetTarget.username}` : ''}`} open={Boolean(resetTarget)}
        onCancel={() => setResetTarget(null)} onOk={() => resetForm.submit()} okText="重置" destroyOnHidden>
        <Form form={resetForm} layout="vertical" onFinish={resetUserPassword} style={{ marginTop: 16 }}>
          <Form.Item name="new_password" label="新密码" rules={[{ required: true, message: '请输入新密码' }, { min: 6, message: '新密码至少 6 位' }]}>
            <Input.Password autoComplete="new-password" placeholder="至少 6 位；重置后该用户的登录会话将全部失效" />
          </Form.Item>
        </Form>
      </Modal>
      <Modal title="新增自定义角色" open={roleOpen} onCancel={() => setRoleOpen(false)} onOk={() => roleForm.submit()} destroyOnHidden width={680}>
        <Form form={roleForm} layout="vertical" onFinish={createRole} style={{ marginTop: 16 }}>
          <Form.Item name="name" label="角色名称" rules={[{ required: true, message: '请输入角色名称' }]}><Input /></Form.Item>
          <Form.Item name="description" label="说明"><Input /></Form.Item>
          <Form.Item name="scope" label="作用域" initialValue="project" rules={[{ required: true }]}><Select options={[{ value: 'project', label: '项目' }, { value: 'product', label: '产品' }]} /></Form.Item>
          <Form.Item name="permissions" label="权限" rules={[{ required: true, message: '至少选择一项权限' }]}>
            <Select mode="multiple" showSearch optionFilterProp="label" options={permissions.filter((p) => p.scope !== 'system').map((p) => ({ value: p.code, label: `${p.code} · ${p.description}` }))} />
          </Form.Item>
        </Form>
      </Modal>
      <Modal title={project ? `分配成员到 ${project.name}` : '分配项目成员'} open={memberOpen} onCancel={() => setMemberOpen(false)} onOk={() => memberForm.submit()} destroyOnHidden>
        <Form form={memberForm} layout="vertical" onFinish={saveProjectMember} style={{ marginTop: 16 }}>
          <Form.Item name="user_id" label="账户" rules={[{ required: true, message: '请选择账户' }]}>
            <Select showSearch optionFilterProp="label" options={assignableUsers.map((item) => ({ value: item.id, label: `${item.display_name || item.username} (${item.username})` }))} />
          </Form.Item>
          <Form.Item name="roles" label="项目角色" rules={[{ required: true, message: '至少选择一个项目角色' }]}>
            <Select mode="multiple" options={memberRoles.map((role) => ({ value: role.code, label: role.name }))} />
          </Form.Item>
        </Form>
      </Modal>
    </PageFrame>
  );
}

/* ---------- 用例生成模板管理（对标 MeterSphere 用例模板/设计方法配置） ---------- */

import { CaseGenerationTemplateSection } from '../../../features/settings-case-template';
import { OpenApiKeysSection } from '../../../features/settings-openapi';
import { NotificationTemplatesSection } from '../../../features/settings-notifications';
