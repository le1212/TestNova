/** 通知中心：铃铛角标、通知抽屉、偏好/详情弹窗、水位线轮询与 toast（自包含）。 */
import { useEffect, useRef, useState } from 'react';
import { App as AntApp, Badge, Button, Drawer, Empty, Input, Popconfirm, Space, Spin, Tooltip } from 'antd';
import { BellOutlined, DeleteOutlined, SettingOutlined } from '@ant-design/icons';
import {
  clearReadNotifications as requestClearReadNotifications,
  deleteNotification as requestDeleteNotification,
  listNotifications,
  markAllNotificationsRead as requestMarkAllNotificationsRead,
  markNotificationRead as requestMarkNotificationRead,
  markNotificationUnread as requestMarkNotificationUnread,
  pollNotifications,
} from '../api/notifications';
import { useNavigate } from 'react-router-dom';
import { useNotificationPolling } from '../model/useNotificationPolling';
import { matchesNotificationFilter, mergeNotifications } from '../model/notificationList';
import { useStore } from '../../../entities/session';
import { hasUnsavedWorkbench } from '../../../entities/requirement';
import {
  NotificationPreferencesModal,
  NotificationDetailModal,
  notificationCategoryOf,
  notificationChip,
  notificationDayKey,
  notificationDayLabel,
  notificationLinks,
  notificationTime,
  notificationTypeLabel,
  type NotificationCategory,
  type NotificationCounts,
  type NotificationItem,
} from '../../../features/notifications';

const EMPTY_NOTIFICATION_COUNTS: NotificationCounts = { all: 0, unread: 0, defect: 0, collab: 0, system: 0 };

export default function NotificationCenter() {
  const navigate = useNavigate();
  const { user, project, projects, setProject } = useStore();
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [notificationLoadingMore, setNotificationLoadingMore] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notificationTotal, setNotificationTotal] = useState(0);
  const [notificationCounts, setNotificationCounts] = useState<NotificationCounts>(EMPTY_NOTIFICATION_COUNTS);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [notificationCategory, setNotificationCategory] = useState<NotificationCategory>('all');
  const [notificationKeyword, setNotificationKeyword] = useState('');
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [preferencesSupported, setPreferencesSupported] = useState(false);
  const [detailNotification, setDetailNotification] = useState<NotificationItem | null>(null);
  const [toastEnabled, setToastEnabled] = useState(true);
  const toastEnabledRef = useRef(true);
  toastEnabledRef.current = toastEnabled;
  // 行内展开的通知 id：点击卡片=展开/收起全文，跳转只由底部链接触发（仅会话内记忆，不落库）
  const [expandedNotifications, setExpandedNotifications] = useState<ReadonlySet<number>>(new Set());

  const [notificationError, setNotificationError] = useState('');
  const notificationRequestRef = useRef(0);
  /** 首屏列表与 poll 共用水位线：列表回包先推进水位，poll 只取增量，避免双份全量。 */
  const notificationWatermarkRef = useRef(0);
  const notificationFilterRef = useRef<{ category: NotificationCategory; keyword: string }>({ category: 'all', keyword: '' });
  notificationFilterRef.current = { category: notificationCategory, keyword: notificationKeyword };

  /** 初始加载只取第一页，角标与分类计数由服务端返回；轮询保持新鲜。 */
  const loadNotifications = async (options: {
    page?: number;
    category?: NotificationCategory;
    keyword?: string;
    beforeId?: number;
    append?: boolean;
    silent?: boolean;
  } = {}) => {
    if (!user) return;
    const page = options.page ?? 1;
    const category = options.category ?? notificationFilterRef.current.category;
    const keyword = options.keyword ?? notificationFilterRef.current.keyword;
    const append = Boolean(options.append);
    const requestId = ++notificationRequestRef.current;
    if (append) setNotificationLoadingMore(true);
    else if (!options.silent) setNotificationLoading(true);
    setNotificationError('');
    try {
      const { data } = await listNotifications({ page, category, keyword, beforeId: options.beforeId });
      // 快速切换分类/搜索时只接受最后一次请求，避免旧响应覆盖新列表
      if (requestId !== notificationRequestRef.current) return;
      const rows: NotificationItem[] = data.rows || [];
      notificationWatermarkRef.current = rows.reduce((latest, item) => Math.max(latest, item.id), notificationWatermarkRef.current);
      setNotifications((current) => append ? mergeNotifications(current, rows) : rows);
      setNotificationTotal(Number(data.total || 0));
      setNotificationCounts(data.counts || EMPTY_NOTIFICATION_COUNTS);
      setUnreadNotifications(Number(data.unread || 0));
      setToastEnabled(data.toast_enabled !== false);
      setPreferencesSupported(typeof data.toast_enabled === 'boolean');
    } catch {
      if (requestId === notificationRequestRef.current && !append && !options.silent) {
        setNotificationError('通知加载失败，请稍后重试');
      }
    } finally {
      if (requestId !== notificationRequestRef.current) return;
      if (append) setNotificationLoadingMore(false);
      else if (!options.silent) setNotificationLoading(false);
    }
  };

  useEffect(() => {
    if (!user) return;
    // 首屏让页面内容与路由分包先占用主线程和连接：通知列表推迟到首帧后的空闲窗口再拉，
    // 角标最多晚到几百毫秒，换取首屏少一个并行请求与一次列表渲染。
    let cancelled = false;
    const run = () => {
      if (!cancelled) void loadNotifications({ page: 1, category: 'all', keyword: '', silent: true });
    };
    const idleHost = window as Window & {
      requestIdleCallback?: (_callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    const handle = idleHost.requestIdleCallback
      ? idleHost.requestIdleCallback(run, { timeout: 800 })
      : window.setTimeout(run, 200);
    return () => {
      cancelled = true;
      if (idleHost.cancelIdleCallback) idleHost.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  /* ---------- 实时推送：水位线轮询 + 右下角卡片；页面隐藏时暂停请求，连续失败按指数退避 ---------- */
  const { notification: toastApi, message } = AntApp.useApp();
  const notifOpenRef = useRef(false);
  notifOpenRef.current = notificationOpen;
  const jumpFromNotificationRef = useRef<(item: NotificationItem, path?: string) => void>();

  const showToastForItem = (item: NotificationItem) => {
    if (!toastEnabledRef.current) return;
    toastApi.open({
      key: `notif-${item.id}`,
      message: item.title || '新通知',
      description: item.content || '',
      icon: notificationChip(item),
      placement: 'bottomRight',
      duration: 10,
      className: 'app-notif-toast',
      onClick: () => {
        toastApi.destroy(`notif-${item.id}`);
        jumpFromNotificationRef.current?.(item);
      },
    });
  };

  useNotificationPolling({
    enabled: Boolean(user),
    watermarkRef: notificationWatermarkRef,
    onSnapshot: (snapshot) => {
      setUnreadNotifications(snapshot.unread);
      if (snapshot.counts) setNotificationCounts(snapshot.counts);
      if (snapshot.toastEnabled !== undefined) setToastEnabled(snapshot.toastEnabled !== false);
      setPreferencesSupported(snapshot.toastSupported);
    },
    onFresh: (fresh) => {
      if (notifOpenRef.current) {
        const filter = notificationFilterRef.current;
        const visible = fresh.filter((item) => matchesNotificationFilter(item, filter.category, filter.keyword));
        if (visible.length) setNotifications((current) => mergeNotifications(current, visible));
        return;
      }
      const preview = fresh.slice(-3);
      preview.forEach((item, index) => {
        if (index === preview.length - 1 && fresh.length > preview.length) {
          showToastForItem({ ...item, content: `${item.content || ''}（另有 ${fresh.length - preview.length} 条新通知）` });
        } else {
          showToastForItem(item);
        }
      });
    },
  });

  const notificationDayGroups = (() => {
    const groups = new Map<string, { label: string; items: NotificationItem[] }>();
    for (const item of notifications) {
      const key = notificationDayKey(item.created_at);
      const group = groups.get(key);
      if (group) group.items.push(item);
      else groups.set(key, { label: notificationDayLabel(item.created_at), items: [item] });
    }
    return [...groups.entries()]
      .sort(([left], [right]) => right.localeCompare(left))
      .map(([, group]) => ({
        ...group,
        // 同一天内按创建时间倒序，id 作为同秒兜底；分页追加后也不会乱序。
        items: group.items.slice().sort((left, right) => (
          right.created_at.localeCompare(left.created_at) || right.id - left.id
        )),
      }));
  })();

  const markNotificationRead = async (item: NotificationItem) => {
    if (item.read_at) return;
    try {
      await requestMarkNotificationRead(item.id);
      setNotifications((current) => current.map((entry) => entry.id === item.id ? { ...entry, read_at: new Date().toISOString() } : entry));
      setUnreadNotifications((count) => Math.max(0, count - 1));
      setNotificationCounts((current) => ({ ...current, unread: Math.max(0, current.unread - 1) }));
      if (notificationCategory === 'unread') setNotificationTotal((total) => Math.max(0, total - 1));
    } catch {
      // Keep the item unread when the server rejects the update.
    }
  };

  const openNotificationDetail = async (item: NotificationItem) => {
    await markNotificationRead(item);
    setDetailNotification({ ...item, read_at: item.read_at || new Date().toISOString() });
  };

  const markNotificationUnread = async (item: NotificationItem) => {
    // 与相邻的已读/删除操作对齐：失败保留原态并提示，不再裸奔产生 unhandled rejection
    try {
      await requestMarkNotificationUnread(item.id);
    } catch {
      message.error('标记未读失败，请重试');
      return;
    }
    setNotifications((current) => current.map((entry) => entry.id === item.id ? { ...entry, read_at: null } : entry));
    setUnreadNotifications((count) => count + 1);
    setNotificationCounts((current) => ({ ...current, unread: current.unread + 1 }));
  };

  const adjustCountsForRemoval = (item: NotificationItem) => {
    const category = notificationCategoryOf(item);
    setNotificationCounts((current) => {
      const next = { ...current, all: Math.max(0, current.all - 1) };
      if (!item.read_at) next.unread = Math.max(0, next.unread - 1);
      next[category] = Math.max(0, next[category] - 1);
      return next;
    });
  };

  const clearReadNotifications = async () => {
    try {
      await requestClearReadNotifications();
      setExpandedNotifications(new Set());
      await loadNotifications({ page: 1, silent: true });
      message.success('已清空已读通知');
    } catch {
      // 清理失败由全局请求错误提示兜底
    }
  };

  const deleteNotification = async (item: NotificationItem): Promise<boolean> => {
    try {
      await requestDeleteNotification(item.id);
      setNotifications((current) => current.filter((entry) => entry.id !== item.id));
      setNotificationTotal((total) => Math.max(0, total - 1));
      adjustCountsForRemoval(item);
      return true;
    } catch {
      // 删除失败保留条目，并保留全局错误提示
      return false;
    }
  };

  const markAllNotificationsRead = async () => {
    if (!unreadNotifications) return;
    try {
      await requestMarkAllNotificationsRead();
      const readAt = new Date().toISOString();
      setNotifications((current) => current.map((item) => item.read_at ? item : { ...item, read_at: readAt }));
      setUnreadNotifications(0);
      setNotificationCounts((current) => ({ ...current, unread: 0 }));
      message.success('已全部标记为已读');
      // 未读 tab 下清空后立即回到空态，避免列表里仍躺着刚标记完的条目
      if (notificationCategory === 'unread') await loadNotifications({ page: 1, silent: true });
    } catch {
      // Keep the badge accurate when the request fails.
    }
  };

  /** 卡片行内点击：展开/收起全文并标已读。跳转不在这里做——那会关抽屉拽走用户，死路通知也永远读不到全文。 */
  const toggleNotification = (item: NotificationItem) => {
    void markNotificationRead(item);
    setExpandedNotifications((current) => {
      const next = new Set(current);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };

  /** 跳转到通知关联的业务对象（卡片底部链接与右下角 toast 共用）：先切到所属项目，深链参数才能在目标页生效。 */
  const jumpFromNotification = async (item: NotificationItem, pathOverride?: string) => {
    // 工作台有未保存编辑时禁止深链切换文档/项目：切换会重置抽屉数据，先让用户保存或关闭
    if (hasUnsavedWorkbench()) {
      toastApi.error({ message: '请先保存并关闭当前测试点工作台' });
      return;
    }
    const target = pathOverride || notificationLinks(item)[0]?.path;
    await markNotificationRead(item);
    if (!target) {
      message.info('该通知暂无关联页面');
      return;
    }
    const targetProject = item.project_id ? projects.find((entry) => entry.id === item.project_id) : null;
    if (targetProject && targetProject.id !== project?.id) setProject(targetProject);
    setNotificationOpen(false);
    navigate(target);
  };
  // 轮询推送的 toast 点击引用最新跳转逻辑（jumpFromNotification 定义在轮询 effect 之后）
  jumpFromNotificationRef.current = jumpFromNotification;

  const openNotificationCenter = () => {
    setNotificationOpen(true);
    setNotificationCategory('all');
    setNotificationKeyword('');
    void loadNotifications({ page: 1, category: 'all', keyword: '' });
  };

  const changeNotificationCategory = (category: NotificationCategory) => {
    setNotificationCategory(category);
    void loadNotifications({ page: 1, category, keyword: notificationKeyword });
  };

  const searchNotifications = (keyword: string) => {
    setNotificationKeyword(keyword);
    void loadNotifications({ page: 1, category: notificationCategory, keyword });
  };

  const loadMoreNotifications = () => {
    if (notificationLoadingMore || notifications.length >= notificationTotal) return;
    const last = notifications[notifications.length - 1];
    void loadNotifications({
      page: 1,
      category: notificationCategory,
      keyword: notificationKeyword,
      beforeId: last?.id,
      append: true,
    });
  };

  const renderNotificationItem = (item: NotificationItem) => {
    const links = notificationLinks(item);
    const expanded = expandedNotifications.has(item.id);
    return (
      <div
        key={item.id}
        className={`app-notification-item${item.read_at ? '' : ' is-unread'}${expanded ? ' is-expanded' : ''}`}
      >
        <div className="app-notification-item-main">
          {/* 正文用原生 button：行内不再嵌套 role=button，跳转/删除按钮可被读屏与键盘独立识别 */}
          <button
            type="button"
            className="app-notification-item-body"
            aria-expanded={expanded}
            onClick={() => toggleNotification(item)}
          >
            <span className="app-notification-item-head">
              <strong>{item.title}</strong>
              <span className="app-notification-type">{notificationTypeLabel(item)}</span>
              <span className="app-notification-item-time">{notificationTime(item.created_at)}</span>
            </span>
            <span className="app-notification-item-content">{item.content || '暂无详细内容'}</span>
          </button>
          <div className="app-notification-item-foot">
            <span className="app-notification-project">{item.project_name || ''}</span>
            <span className="app-notification-links">
              <button type="button" onClick={() => void openNotificationDetail(item)}>详情</button>
              {links.map((link) => (
                <button
                  key={link.path}
                  type="button"
                  onClick={() => void jumpFromNotification(item, link.path)}
                >
                  {link.label} →
                </button>
              ))}
            </span>
          </div>
        </div>
        <Popconfirm title="删除该通知？" okText="删除" cancelText="取消" onConfirm={() => void deleteNotification(item)}>
          <Button
            className="app-notification-delete"
            size="small"
            type="text"
            danger
            icon={<DeleteOutlined />}
          />
        </Popconfirm>
      </div>
    );
  };

  // 详情页和执行页的地址需要映射回对应的父级导航项；老分析路由重定向后的落地页也归并到对应菜单项。
  return (
    <>
      <Badge count={unreadNotifications} overflowCount={99} offset={[-2, 2]}>
        <Button
          type="text"
          className="app-notification-trigger"
          aria-label="打开通知中心"
          icon={<BellOutlined />}
          onClick={openNotificationCenter}
        />
      </Badge>
      <Drawer
        className="app-notification-drawer"
        placement="right"
        width={390}
        title={<div className="app-notification-title"><BellOutlined /><span>通知中心</span>{unreadNotifications > 0 && <Badge count={unreadNotifications} overflowCount={99} />}</div>}
        open={notificationOpen}
        onClose={() => setNotificationOpen(false)}
        destroyOnHidden={false}
        extra={
          <Space size={4}>
            {preferencesSupported && (
              <Tooltip title="通知偏好">
                <Button type="text" size="small" aria-label="通知偏好" icon={<SettingOutlined />} onClick={() => setPreferencesOpen(true)} />
              </Tooltip>
            )}
            <Button type="link" size="small" disabled={!unreadNotifications} onClick={() => void markAllNotificationsRead()}>全部已读</Button>
            <Popconfirm title="清空所有已读通知？" okText="清空" cancelText="取消" onConfirm={() => void clearReadNotifications()}>
              <Button type="link" size="small" danger disabled={notificationCounts.all <= notificationCounts.unread}>清空已读</Button>
            </Popconfirm>
          </Space>
        }
      >
        <div className="app-notification-categories" role="tablist" aria-label="通知分类">
          {([
            ['all', '全部'], ['unread', '未读'], ['defect', '缺陷提醒'], ['collab', '协作'], ['system', '系统通知'],
          ] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={notificationCategory === key} className={notificationCategory === key ? 'is-active' : ''} onClick={() => changeNotificationCategory(key)}>
              {label}<span>{notificationCounts[key]}</span>
            </button>
          ))}
        </div>
        <div className="app-notification-search">
          <Input.Search
            allowClear
            placeholder="搜索通知标题或内容"
            value={notificationKeyword}
            onChange={(event) => {
              const value = event.target.value;
              setNotificationKeyword(value);
              if (!value) searchNotifications('');
            }}
            onSearch={searchNotifications}
          />
        </div>
        {notificationLoading ? <div className="app-notification-loading"><Spin size="small" /></div>
          : notificationError ? (
            <div className="app-notification-error">
              <Empty description={notificationError} />
              <Button size="small" onClick={() => void loadNotifications({ page: 1 })}>重试</Button>
            </div>
          ) : notificationDayGroups.length ? (
            <div className="app-notification-list">
              {notificationDayGroups.map((group) => (
                <section key={group.label}>
                  <div className="app-notification-group">{group.label}</div>
                  {group.items.map(renderNotificationItem)}
                </section>
              ))}
              {notifications.length < notificationTotal && (
                <div className="app-notification-more">
                  <Button size="small" loading={notificationLoadingMore} onClick={loadMoreNotifications}>
                    加载更多（{notifications.length}/{notificationTotal}）
                  </Button>
                </div>
              )}
            </div>
          ) : <Empty className="app-notification-empty" description={notificationCategory === 'unread' ? '暂无未读通知' : '暂无通知'} />}
      </Drawer>
      <NotificationPreferencesModal
        open={preferencesOpen}
        onClose={() => setPreferencesOpen(false)}
        onSaved={() => { void loadNotifications({ page: 1, silent: true }); }}
      />
      <NotificationDetailModal
        item={detailNotification}
        canMarkUnread={preferencesSupported}
        onClose={() => setDetailNotification(null)}
        onJump={(path) => {
          const item = detailNotification;
          setDetailNotification(null);
          if (item) void jumpFromNotification(item, path);
        }}
        onMarkUnread={markNotificationUnread}
        onDelete={deleteNotification}
      />

    </>
  );
}
