/** 用例留言与动作历史抽屉：留言通知负责人和管理员；动态展示字段变更对比与负责人变更。 */
import {
  useEffect,
  useState } from 'react';
import { Avatar,
  Button,
  Drawer,
  Input,
  Spin,
  Tabs,
  Tooltip,
  Empty,
} from 'antd';
import { ArrowUpOutlined, UserOutlined } from '@ant-design/icons';
import { enterToSend } from '../../ai';
import { fetchCaseComments, fetchCaseActions, addCaseComment } from '../api/collaborationClient';

interface Props {
  caseId: number;
  open: boolean;
  onClose: () => void;
}

const ACTION_LABELS: Record<string, string> = {
  create: '创建用例',
  update: '修改用例',
  restore: '从回收站恢复',
  execution_maintain: '执行中维护',
  execution_maintain_undo: '撤销维护',
};

interface FieldChange { field: string; label: string; old: string; new: string }

export default function CaseCollaborationDrawer({ caseId, open, onClose }: Props) {
  const [comments, setComments] = useState<any[]>([]);
  const [actions, setActions] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [content, setContent] = useState('');
  const [sending, setSending] = useState(false);

  const load = async () => {
    if (!caseId) return;
    setLoading(true);
    try {
      const [commentRes, actionRes] = await Promise.all([
        fetchCaseComments(caseId),
        fetchCaseActions(caseId),
      ]);
      setComments(commentRes.data || []);
      setActions(actionRes.data || []);
    } catch {
      // 列表加载失败时保留空态
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && caseId) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, caseId]);

  const send = async () => {
    const text = content.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await addCaseComment(caseId, text);
      setContent('');
      await load();
    } finally {
      setSending(false);
    }
  };

  return (
    <Drawer
      title="留言与动态"
      placement="right"
      width={440}
      open={open}
      onClose={onClose}
      destroyOnHidden
      styles={{ body: { display: 'flex', flexDirection: 'column', padding: '12px 16px' } }}
    >
      <Tabs
        className="case-collab-tabs"
        size="small"
        items={[
          {
            key: 'comments',
            label: `留言（${comments.length}）`,
            children: (
              <div className="case-collab-tab">
                <div className="case-collab-scroll">
                  {loading ? <div className="case-collab-loading"><Spin size="small" /></div> : comments.length ? comments.map((item) => (
                    <div key={item.id} className="case-collab-comment">
                      <Avatar size={26} icon={<UserOutlined />} />
                      <div className="case-collab-comment-main">
                        <div className="case-collab-comment-head"><strong>{item.user_name || '匿名'}</strong><span>{item.created_at}</span></div>
                        <div className="case-collab-comment-content">{item.content}</div>
                      </div>
                    </div>
                  )) : <Empty description="暂无留言，说点什么吧" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
                </div>
                <div className="case-collab-editor chat-input-shell">
                  <Input.TextArea
                    rows={3}
                    value={content}
                    maxLength={2000}
                    placeholder="留言反馈会通知用例负责人和管理员"
                    onChange={(event) => setContent(event.target.value)}
                    onKeyDown={enterToSend(() => void send())}
                  />
                  <div className="chat-input-actions">
                    <span className="muted">Enter 发送，Shift+Enter 换行</span>
                    <Tooltip title="发送">
                      <Button type="primary" className="chat-input-send" icon={<ArrowUpOutlined />} aria-label="发送" loading={sending} disabled={!content.trim()} onClick={() => void send()} />
                    </Tooltip>
                  </div>
                </div>
              </div>
            ),
          },
          {
            key: 'actions',
            label: `动态（${actions.length}）`,
            children: (
              <div className="case-collab-tab">
                <div className="case-collab-scroll">
                  {loading ? <div className="case-collab-loading"><Spin size="small" /></div> : actions.length ? actions.map((item) => {
                    let changes: FieldChange[] = [];
                    try { changes = JSON.parse(item.changes || '[]'); } catch { changes = []; }
                    return (
                      <div key={item.id} className="case-collab-action">
                        <div className="case-collab-action-head">
                          <strong>{ACTION_LABELS[item.action] || item.action}</strong>
                          <Tooltip title={item.created_at}><span>{item.created_at}</span></Tooltip>
                        </div>
                        <div className="muted">{item.user_name || '系统'}{item.summary ? ` · ${item.summary}` : ''}</div>
                        {changes.length > 0 && (
                          <div className="case-collab-changes">
                            {changes.map((change) => (
                              <div key={`${change.field}-${change.old}-${change.new}`} className="case-collab-change">
                                <span className="case-collab-change-label">{change.label}</span>
                                <span className="case-collab-change-old">{change.old}</span>
                                <span className="case-collab-change-arrow">→</span>
                                <span className="case-collab-change-new">{change.new}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  }) : <Empty description="暂无动作记录" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
                </div>
              </div>
            ),
          },
        ]}
      />
    </Drawer>
  );
}
