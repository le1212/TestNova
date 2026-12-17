/** 公共应用外壳：项目切换、导航菜单、账户菜单和页面出口。 */
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState } from 'react';
import { App as AntApp,
  Layout,
  Menu,
  Select,
  Dropdown,
  Button,
  Tooltip,
  Space,
  Drawer,
  Badge,
  Input,
  Popconfirm,
  Spin,
  Empty,
} from 'antd';
import {
  AppstoreOutlined,
  FileSearchOutlined,
  BranchesOutlined,
  RobotOutlined,
  SettingOutlined,
  LogoutOutlined,
  DownOutlined,
  BellOutlined,
  ApiOutlined,
  FileProtectOutlined,
  PictureOutlined,
  BugOutlined,
  ThunderboltOutlined,
  TeamOutlined,
  HistoryOutlined,
  FileDoneOutlined,
  CodeOutlined,
  DeleteOutlined,
  UserOutlined,
  DashboardOutlined,
  ApartmentOutlined,
} from '@ant-design/icons';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useStore, type Project } from '../../../entities/session';

import { isSystemAdmin } from '../../../shared/lib/permissions';

// 白名单判定是纯函数（shared/lib），不能从 agent-dock 切片 index 拿：index 静态再导出
// AgentDock 组件，会把整个 AI 会话内核拖回首屏，lazy 加载随之失效。
import { isDockRoute } from '../../../shared/lib/dockRoute';
import { NotificationCenter } from '../../notification-center';
import { ProfileModal } from '../../../features/profile';
import { UserAvatar } from '../../../shared/ui';
// 悬浮 AI 助手入口（含整个 AI 会话引擎）按需加载：白名单外页面（绝大多数）不参与首屏
// 下载与解析，lazy chunk 在首次进入白名单路由时才拉取。白名单判定在组件内部维护。
const AgentDock = lazy(() => import('../../agent-dock'));

const { Sider, Content } = Layout;

export default function AppLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, org, orgs, setOrg, project, projects, setProject, loadProjects, projectEpoch } = useStore();
  const roleLabel = isSystemAdmin(user) ? '管理员' : user?.role === 'member' ? '成员' : '只读';
  // 左下角账号菜单的开合状态：菜单打开期间强制隐藏名称上的角色 Tooltip，避免与菜单项重叠
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  // 项目切换下拉的受控开合与搜索词。防 Chrome 自动填充链：Chrome 会把保存的登录用户名
  // 填进下拉框的搜索输入框，rc-select 对任何 input 事件都会拉起下拉（triggerOnSearch →
  // onToggleOpen(true)），表现为「进设置页自动弹出下拉 + 搜索词 admin + 暂无数据」。
  // 防御：open 受控 + 交互门禁——只有真实的指针按下/按键（捕获阶段标记）才允许打开，
  // 自动填充只有 input 事件、没有交互，会被拒绝且受控搜索词不更新（填充值被 React 还原）。
  const [projectSelectOpen, setProjectSelectOpen] = useState(false);
  const [projectSearch, setProjectSearch] = useState('');
  const projectInteractRef = useRef(false);

  useEffect(() => {
    if (user) void loadProjects();
  }, [user?.id, loadProjects]);

  // 原生层兜底：Chrome 表单式填充不走 React 受控链路（没有重渲染就不会还原 DOM 值），
  // 在 input 元素上直接标记 autocomplete 并挂填充回退——1 秒内没有真实按键的 input 事件
  // 视为自动填充，下一拍清空；真实键入有 keydown 标记放行。
  useEffect(() => {
    const input = document.querySelector<HTMLInputElement>('.app-project-switch input');
    if (!input) return;
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('name', 'tcm-project-search');
    let keyedUntil = 0;
    const onKeyDown = () => { keyedUntil = Date.now() + 1000; };
    const onNativeInput = () => {
      if (Date.now() < keyedUntil || !input.value) return;
      setTimeout(() => {
        if (Date.now() >= keyedUntil && input.value) {
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, 0);
    };
    input.addEventListener('keydown', onKeyDown, true);
    input.addEventListener('input', onNativeInput);
    return () => {
      input.removeEventListener('keydown', onKeyDown, true);
      input.removeEventListener('input', onNativeInput);
    };
  }, []);

  const segment = location.pathname.split('/')[1] || 'projects';
  const selected = segment === 'stats' || segment === 'reports' ? '/quality-reports'
    : segment === 'execute' ? '/versions'
      : segment === 'cases' ? '/cases'
        : segment === 'versions' ? '/versions'
          : `/${segment}`;

  /**
   * 导航按测试生命周期分组：概览 → 设计资产 → 执行协同 → 质量 → 洞察。
   * 同一图标不得指向不同目的地（扫读依赖图标唯一性）。
   */
  const menuItems = [
    { type: 'group' as const, label: '概览', children: [
      { key: '/projects', icon: <AppstoreOutlined />, label: '项目概览' },
      { key: '/my-workspace', icon: <UserOutlined />, label: '我的工作台' },
      { key: '/organizations', icon: <ApartmentOutlined />, label: '组织协作' },
    ] },
    ...(project ? [{ type: 'group' as const, label: '测试资产', children: [
      { key: '/requirements', icon: <FileProtectOutlined />, label: '需求管理' },
      { key: '/prototypes', icon: <PictureOutlined />, label: '原型库' },
      { key: '/cases', icon: <FileSearchOutlined />, label: '用例库' },
      { key: '/apitest', icon: <ApiOutlined />, label: '接口测试' },
      { key: '/automation', icon: <ThunderboltOutlined />, label: '自动化测试' },
    ] }] : []),
    ...(project ? [{ type: 'group' as const, label: '执行与协同', children: [
      { key: '/collaboration', icon: <TeamOutlined />, label: '研发协作' },
      { key: '/versions', icon: <BranchesOutlined />, label: '版本测试' },
      { key: '/regression', icon: <CodeOutlined />, label: '变更回归' },
      { key: '/records', icon: <HistoryOutlined />, label: '执行记录' },
      { key: '/performance', icon: <DashboardOutlined />, label: '性能测试' },
    ] }] : []),
    ...(project ? [{ type: 'group' as const, label: '质量', children: [
      { key: '/defects', icon: <BugOutlined />, label: '缺陷管理' },
      { key: '/quality-reports', icon: <FileDoneOutlined />, label: '质量报告' },
    ] }] : []),
  ];

  // 底部固定工具区：不随导航滚动，放置工具型入口而非报告/资产
  const pinnedItems = [
    ...(project ? [{ key: '/ai', icon: <RobotOutlined />, label: 'AI 工作台' }] : []),
    ...(isSystemAdmin(user)
      ? [{ key: '/settings', icon: <SettingOutlined />, label: '系统设置' }]
      : []),
  ];

  const onLogout = () => {
    localStorage.removeItem('tcm_token');
    localStorage.removeItem('tcm_user');
    useStore.setState({ user: null, project: null });
    navigate('/login');
  };

  return (
    <Layout className={`app-layout${/^\/versions\/\d+$/.test(location.pathname) ? ' app-layout-version-detail' : ''}`}>
      <Sider width={236} theme="light" className="app-sider">
        <div className="app-brand">
          <span className="app-brand-mark">T</span>
          <span>测试管理</span>
        </div>
        <div
          className="app-project-switch"
          onPointerDownCapture={() => { projectInteractRef.current = true; }}
          onKeyDownCapture={() => { projectInteractRef.current = true; }}
        >
          {/* 组织选择器（对标 MeterSphere 系统-组织-项目分层）：仅一个组织时无需选择，直接隐藏降维为原项目切换器 */}
          {orgs.length > 1 && (
            <Select
              style={{ width: '100%', marginBottom: 8 }}
              placeholder="选择组织"
              value={org?.id}
              onChange={(id) => setOrg(orgs.find((candidate) => candidate.id === id) || null)}
              popupMatchSelectWidth={280}
              showSearch
              filterOption={(input, option) => String(option?.name || '').toLowerCase().includes(input.trim().toLowerCase())}
              options={orgs.map((candidate) => ({
                value: candidate.id,
                name: candidate.name,
                label: (
                  <span title={candidate.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, minWidth: 0, width: '100%' }}>
                    <span className="text-ellipsis" style={{ flex: 1, minWidth: 0 }}>{candidate.name}</span>
                    <span className="muted" style={{ flex: 'none' }}>{candidate.project_count} 项目</span>
                  </span>
                ),
              }))}
            />
          )}
            <Select
              style={{ width: '100%' }}
              placeholder="选择项目"
              value={project?.id}
              onChange={(id) => setProject(projects.find((p) => p.id === id) || null)}
              // 固定浮层宽度：popupMatchSelectWidth={false} 的内容自适应没有 min/max 约束，
              // 且 rc-select 不消费 styles.popup.root，宽度会缩成窄条；数字用法让浮层稳定 280px
              popupMatchSelectWidth={280}
              showSearch
              // label 是 JSX 元素，optionFilterProp="label" 会把元素 String 化成 [object Object]
              // 导致搜索永远匹配不到（既有缺陷）；改为按项目名自定义过滤
              filterOption={(input, option) => String(option?.name || '').toLowerCase().includes(input.trim().toLowerCase())}
              open={projectSelectOpen}
              onDropdownVisibleChange={(open) => {
                if (!open) {
                  projectInteractRef.current = false;
                  setProjectSelectOpen(false);
                  return;
                }
                // 没有真实指针/按键交互的打开请求（Chrome 自动填充的 input 事件）一律拒绝
                if (!projectInteractRef.current) return;
                projectInteractRef.current = false;
                setProjectSelectOpen(true);
              }}
              searchValue={projectSearch}
              onSearch={(text) => { if (projectSelectOpen || projectInteractRef.current) setProjectSearch(text); }}
              onBlur={() => setProjectSearch('')}
              // 组织上下文过滤：选中组织时优先展示该组织与未分组项目；orgs 仅一个时（当前默认态）不过滤
              options={(org && orgs.length > 1 ? projects.filter((p) => !p.org_id || p.org_id === org.id) : projects).map((p) => ({
                value: p.id,
                name: p.name,
                label: (
                  <span
                    title={p.name}
                    style={{ display: 'flex', justifyContent: 'space-between', gap: 8, minWidth: 0, width: '100%' }}
                  >
                    <span className="text-ellipsis" style={{ flex: 1, minWidth: 0 }}>{p.name}</span>
                    {p.status === 'archived' && <span className="muted" style={{ flex: 'none' }} title="已归档项目可在「项目概览」中恢复或删除">已归档</span>}
                  </span>
                ),
              }))}
            />
        </div>
        <Menu
          className="app-menu"
          mode="inline"
          selectedKeys={[selected]}
          items={menuItems}
          onClick={({ key }) => navigate(key)}
        />
        {pinnedItems.length > 0 && (
          <div className="app-menu-pinned">
            <Menu
              className="app-menu is-pinned"
              mode="inline"
              selectedKeys={[selected]}
              items={pinnedItems}
              onClick={({ key }) => navigate(key)}
            />
          </div>
        )}
        <div
          style={{
            marginTop: 'auto',
            padding: '12px 16px 14px',
            borderTop: '1px solid var(--line-soft)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <Dropdown
            menu={{
              items: [
                { key: 'role', label: `角色：${roleLabel}`, disabled: true },
                { type: 'divider' },
                { key: 'profile', icon: <UserOutlined />, label: '个人信息', onClick: () => setProfileOpen(true) },
                { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', onClick: onLogout },
              ],
            }}
            onOpenChange={(open) => setAccountMenuOpen(open)}
            trigger={['click']}
          >
            <Space style={{ cursor: 'pointer', minWidth: 0 }} size={8}>
              <UserAvatar name={user?.display_name || user?.username} size={28} />
              {/* 只悬浮在名称上且停顿 1 秒才出角色提示；菜单打开期间强制隐藏，避免盖住菜单项 */}
              <Tooltip
                title={`${user?.display_name || user?.username || ''}（${roleLabel}）`}
                mouseEnterDelay={1}
                open={accountMenuOpen ? false : undefined}
              >
                <span className="text-ellipsis" style={{ fontSize: 13, color: '#59636e', maxWidth: 110 }}>
                  {user?.display_name || user?.username}
                </span>
              </Tooltip>
              {isSystemAdmin(user) && (
                <span className="role-badge-admin">管理员</span>
              )}
              <DownOutlined style={{ fontSize: 10, color: '#b9bec7' }} />
            </Space>
          </Dropdown>
          <NotificationCenter />
        </div>
      </Sider>
      <Layout>
        <Content className={`page-content${location.pathname.startsWith('/ai') ? ' ai-page-content' : ''}${/^\/versions\/\d+$/.test(location.pathname) ? ' version-page-content' : ''}${location.pathname === '/cases' ? ' cases-page-content' : ''}${location.pathname === '/requirements' ? ' requirements-page-content' : ''}`}>
          {/* 页面按「路径 + 项目切换代数」重建：刷新时快照已就位，代数不变，不再二次挂载重复请求。 */}
          <Outlet key={`${location.pathname}:${projectEpoch}`} />
        </Content>
      </Layout>
      <ProfileModal open={profileOpen} onClose={() => setProfileOpen(false)} />
      {/* 悬浮 AI 助手入口：仅在白名单路由渲染，非白名单页面不触发 chunk 下载与任务轮询 */}
      <Suspense fallback={null}>
        {isDockRoute(location.pathname) && <AgentDock />}
      </Suspense>
    </Layout>
  );
}
