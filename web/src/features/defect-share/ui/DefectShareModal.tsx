/** 缺陷分享弹层：生成只读分享链接（可选密码/有效期）、复制、管理并撤销已有分享。 */
import { useEffect, useState } from 'react';
import { Alert, App, Button, DatePicker, Form, Input, List, Modal, Popconfirm, Space, Switch, Tag, Typography } from 'antd';
import { DeleteOutlined, ShareAltOutlined } from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import { fetchDefectShares, createDefectShare, revokeDefectShare } from '../api/shareClient';
import { formatDate } from '../../../shared/lib/date';

type ShareRow = {
  id: number;
  expires_at: string | null;
  creator_name: string | null;
  created_at: string;
  revoked_at: string | null;
};

/** 分享记录是否仍然有效：未撤销且未过期 */
function isShareActive(share: ShareRow): boolean {
  if (share.revoked_at) return false;
  if (!share.expires_at) return true;
  return dayjs(share.expires_at).valueOf() > Date.now();
}

function shareExpiryText(share: ShareRow): string {
  if (!share.expires_at) return '永久有效';
  return `有效期至 ${formatDate(share.expires_at, 'YYYY-MM-DD HH:mm')}`;
}

export default function DefectShareModal({ defectId, open, onClose }: { defectId: number; open: boolean; onClose: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [useExpiry, setUseExpiry] = useState(true);
  const [createdLink, setCreatedLink] = useState('');

  const loadShares = async () => {
    setLoading(true);
    try {
      const data = await fetchDefectShares(defectId);
      setShares(data.shares || []);
    } catch {
      message.error('分享记录加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && defectId > 0) {
      setCreatedLink('');
      form.resetFields();
      loadShares();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defectId]);

  const createShare = async (values: { password?: string; expires_at?: Dayjs | null }) => {
    const password = usePassword ? String(values.password || '').trim() : '';
    if (usePassword && !password) {
      message.warning('请输入访问密码');
      return;
    }
    const expiresAt = useExpiry && values.expires_at ? values.expires_at.format('YYYY-MM-DD HH:mm:ss') : null;
    setCreating(true);
    try {
      const data = await createDefectShare(defectId, { password, expires_at: expiresAt });
      setCreatedLink(`${window.location.origin}${data.url.replace(/^\/api/, '')}`);
      message.success('分享链接已生成');
      form.resetFields();
      setUsePassword(false);
      await loadShares();
    } catch {
      message.error('分享链接生成失败，请重试');
    } finally {
      setCreating(false);
    }
  };

  const revokeShare = async (shareId: number) => {
    try {
      await revokeDefectShare(shareId);
      message.success('分享已撤销，链接即刻失效');
      await loadShares();
    } catch {
      message.error('撤销失败，请重试');
    }
  };

  return (
    <Modal
      title={
        <Space>
          <ShareAltOutlined />
          <span>分享缺陷</span>
        </Space>
      }
      open={open}
      onCancel={onClose}
      footer={null}
      width={560}
      destroyOnHidden
    >
      <Alert
        type="info"
        showIcon
        message="通过链接可只读查看缺陷详情；收件人无需登录本系统。"
        style={{ marginBottom: 16 }}
      />

      <Form form={form} layout="vertical" onFinish={createShare}>
        <Space align="start" style={{ display: 'flex' }} size={16}>
          <Form.Item label="访问密码" style={{ flex: '0 0 auto' }}>
            <Switch checked={usePassword} onChange={setUsePassword} />
          </Form.Item>
          {usePassword && (
            <Form.Item name="password" rules={[{ required: true, message: '请输入访问密码' }]} style={{ flex: 1 }}>
              <Input.Password placeholder="收件人需凭密码查看" autoComplete="new-password" />
            </Form.Item>
          )}
        </Space>
        <Space align="start" style={{ display: 'flex' }} size={16}>
          <Form.Item label="有效期" style={{ flex: '0 0 auto' }}>
            <Switch checked={useExpiry} onChange={setUseExpiry} />
          </Form.Item>
          {useExpiry && (
            <Form.Item
              name="expires_at"
              initialValue={dayjs().add(7, 'day').endOf('day')}
              rules={[{ required: true, message: '请选择到期时间' }]}
              style={{ flex: 1 }}
            >
              <DatePicker showTime style={{ width: '100%' }} />
            </Form.Item>
          )}
        </Space>
        <Button type="primary" htmlType="submit" loading={creating} icon={<ShareAltOutlined />}>
          生成分享链接
        </Button>
      </Form>

      {createdLink && (
        <div className="defect-share-created" style={{ marginTop: 16 }}>
          <Typography.Paragraph
            copyable={{ text: createdLink, tooltips: ['复制分享链接', '已复制'] }}
            style={{ marginBottom: 0 }}
          >
            {createdLink}
          </Typography.Paragraph>
        </div>
      )}

      <div style={{ marginTop: 24 }}>
        <List
          header={<b>已创建的分享</b>}
          loading={loading}
          dataSource={shares}
          locale={{ emptyText: '暂无分享记录' }}
          renderItem={(share) => {
            const active = isShareActive(share);
            return (
              <List.Item
                actions={[
                  <Popconfirm
                    key="revoke"
                    title="撤销后链接即刻失效"
                    okText="撤销"
                    cancelText="取消"
                    disabled={!active}
                    onConfirm={() => revokeShare(share.id)}
                  >
                    <Button type="text" size="small" danger icon={<DeleteOutlined />} disabled={!active} aria-label="撤销分享" />
                  </Popconfirm>,
                ]}
              >
                <List.Item.Meta
                  title={
                    <Space size={8} wrap>
                      <Tag color={active ? 'green' : 'default'}>{active ? '有效' : share.revoked_at ? '已撤销' : '已过期'}</Tag>
                      <span style={{ fontSize: 13 }}>{shareExpiryText(share)}</span>
                    </Space>
                  }
                  description={`${share.creator_name || '未知'} 创建于 ${formatDate(share.created_at, 'YYYY-MM-DD HH:mm')}`}
                />
              </List.Item>
            );
          }}
        />
      </div>
    </Modal>
  );
}
