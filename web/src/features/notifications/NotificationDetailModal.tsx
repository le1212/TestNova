/** 通知详情弹窗：长内容/完整元信息的阅读面，跳转与行内展开互不替代。 */
import { useState } from 'react';
import { Button, Modal, Popconfirm, Space, Tag } from 'antd';
import {
  notificationLinks,
  notificationTime,
  notificationTypeLabel,
  type NotificationItem,
} from './meta';

export default function NotificationDetailModal({
  item,
  canMarkUnread,
  onClose,
  onJump,
  onMarkUnread,
  onDelete,
}: {
  item: NotificationItem | null;
  canMarkUnread: boolean;
  onClose: () => void;
  onJump: (path: string) => void;
  onMarkUnread: (item: NotificationItem) => Promise<void>;
  onDelete: (item: NotificationItem) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  if (!item) return null;
  const links = notificationLinks(item);

  const markUnread = async () => {
    setBusy(true);
    try {
      await onMarkUnread(item);
      onClose();
    } catch {
      // 失败由全局请求错误提示兜底，弹窗保持打开便于重试
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      if (await onDelete(item)) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="通知详情"
      open
      onCancel={onClose}
      destroyOnHidden
      width={560}
      footer={(
        <Space>
          {canMarkUnread && item.read_at && (
            <Button loading={busy} onClick={() => void markUnread()}>标记为未读</Button>
          )}
          <Popconfirm title="删除该通知？" okText="删除" cancelText="取消" onConfirm={() => void remove()}>
            <Button danger loading={busy}>删除</Button>
          </Popconfirm>
          <Button type="primary" onClick={onClose}>关闭</Button>
        </Space>
      )}
    >
      <div className="app-notification-detail">
        <div className="app-notification-detail-head">
          <strong>{item.title}</strong>
          <Tag>{notificationTypeLabel(item)}</Tag>
        </div>
        <div className="app-notification-detail-meta">
          <span>项目：{item.project_name || '系统级通知'}</span>
          <span>时间：{notificationTime(item.created_at)}</span>
          <span>状态：{item.read_at ? '已读' : '未读'}</span>
        </div>
        <div className="app-notification-detail-content">{item.content || '暂无详细内容'}</div>
        {links.length > 0 && (
          <div className="app-notification-detail-actions">
            {links.map((link) => (
              <Button key={link.path} type="link" size="small" onClick={() => onJump(link.path)}>
                {link.label} →
              </Button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
