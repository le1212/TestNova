/** 项目概览，以及项目和模块管理工作区。 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState } from 'react';
import {
  App as AntApp,
  Avatar,
  Button,
  Drawer,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Skeleton,
  Space,
  Tag,
  Alert,
  Switch,
  Empty,
} from 'antd';
import {
  BugOutlined, DeleteOutlined, EditOutlined, InboxOutlined, PlayCircleOutlined, PlusOutlined,
  ProjectOutlined, ReloadOutlined, RollbackOutlined, ArrowUpOutlined, ArrowDownOutlined
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { downloadServerFile, triggerDownload } from '../../../shared/api/client';
import { errorText } from '../../../shared/lib/errorText';
import { can, isSystemAdmin } from '../../../shared/lib/permissions';
import { useStore, type Project } from '../../../entities/session';
import { addProjectMember, createProject, createProjectEndpoint, deleteProject, deleteProjectEndpoint, getProjectOverview, listAllProjects, listProjectAssignableUsers, listProjectDimensions, listProjectMembers, listProjectRoles, patchProjectStatus, removeProjectMember, updateProject } from '../../../entities/project';
import { readProjectDefectOverview } from '../../../entities/defect';
import { generateVersionStatsReport } from '../../../entities/stats';
import { PageFrame, WorkspaceSection, ResizableTable, DangerConfirm } from '../../../shared/ui';

import { AutomationEnvironmentManager } from '../../../features/automation-environment';
import ProjectOverviewPanel from './ProjectOverviewPanel';


/** 成员权限档位：预设直选角色码，custom 展开角色多选；与后端内置角色 code 对应。 */
const MEMBER_TIERS: Array<{ value: string; label: string; hint: string }> = [
  { value: 'project_admin', label: '全部权限', hint: '项目内全部操作，含成员管理与项目设置' },
  { value: 'tester', label: '标准成员', hint: '维护用例、执行测试、处理缺陷' },
  { value: 'project_guest', label: '只读访客', hint: '仅查看项目内容' },
  { value: 'custom', label: '自定义', hint: '按具体角色组合授权（开发 / 测试 / 发布等）' },
];
const MEMBER_TIER_LABEL: Record<string, string> = { project_admin: '全部权限', tester: '标准成员', project_guest: '只读访客' };
/** 档位胶囊配色：仅「全部权限」用强调色，其余档位统一中性色，避免多标签争色。 */
const MEMBER_TIER_CLASS: Record<string, string> = { project_admin: ' is-admin' };

interface ProjectMemberRow {
  user_id: number;
  username: string;
  display_name: string;
  status: string;
  roles: Array<{ code: string; name: string }>;
}

export default function ProjectWorkspace() {
  const { project, projects, setProject, loadProjects } = useStore();
  const navigate = useNavigate();
  const { message, modal } = AntApp.useApp();
  const user = useStore((s) => s.user);
  const canWrite = ['admin', 'member'].includes(user?.role || '');
  const isSystemAdminUser = isSystemAdmin(user);
  // 成员管理入口可见性：后端 project.member.manage 口径（系统管理员直通）
  const canManageMembersOf = (item: Project) => can(user, item, 'project.member.manage');
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [overview, setOverview] = useState<Record<string, any> | null>(null);
  const [defectOverview, setDefectOverview] = useState<Record<string, any> | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState('');
  const [projectSwitching, setProjectSwitching] = useState(false);
  const [projectListLoading, setProjectListLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  // 默认展示全部状态：已归档项目的「恢复 / 删除」入口必须一眼可见，不能藏在过滤器后面
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'archived'>('all');
  const [form] = Form.useForm();
  const [endpointDrafts, setEndpointDrafts] = useState<Array<{ id: number; name: string; enabled: boolean }>>([]);
  const [newEndpointName, setNewEndpointName] = useState('');
  const [automationEnvironmentOpen, setAutomationEnvironmentOpen] = useState(false);
  const [memberRows, setMemberRows] = useState<ProjectMemberRow[]>([]);
  const [projectRoles, setProjectRoles] = useState<Array<{ code: string; name: string }>>([]);
  const [assignableUsers, setAssignableUsers] = useState<Array<{ id: number; username: string; display_name: string }>>([]);
  const [memberModalOpen, setMemberModalOpen] = useState(false);
  const [memberTarget, setMemberTarget] = useState<ProjectMemberRow | null>(null);
  const [memberSaving, setMemberSaving] = useState(false);
  const [memberForm] = Form.useForm();
  const projectsTableRef = useRef<HTMLDivElement>(null);
  const [projectsScrollY, setProjectsScrollY] = useState(360);
  const overviewRequestRef = useRef(0);
  const overviewControllerRef = useRef<AbortController | null>(null);

  // 项目表体高度跟随视口，短列表时分页仍贴底（与用例库同一模式）
  useLayoutEffect(() => {
    const card = projectsTableRef.current;
    if (!card) return;
    const update = () => {
      const next = Math.max(200, Math.floor(card.clientHeight - 92));
      setProjectsScrollY((current) => (current === next ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(card);
    return () => observer.disconnect();
  }, []);

  const loadOverview = async (pid?: number) => {
    const id = pid ?? project?.id;
    if (!id) {
      setOverview(null);
      setDefectOverview(null);
      setOverviewError('');
      setOverviewLoading(false);
      setProjectSwitching(false);
      return;
    }

    overviewControllerRef.current?.abort();
    const controller = new AbortController();
    overviewControllerRef.current = controller;
    const requestId = ++overviewRequestRef.current;
    setOverviewLoading(true);
    setOverviewError('');
    try {
      // 缺陷概览是附属卡片：不让它的超时阻塞主项目概览，也不把它的失败误报成整页失败。
      const defectPromise = readProjectDefectOverview(id, controller.signal)
        .then((response) => response.data)
        .catch(() => null);
      const { data } = await getProjectOverview(id, { signal: controller.signal });
      if (requestId !== overviewRequestRef.current || controller.signal.aborted || project?.id !== id) return;
      setOverview(data);
      setOverviewLoading(false);
      void defectPromise.then((data) => {
        if (requestId === overviewRequestRef.current && !controller.signal.aborted && project?.id === id) {
          setDefectOverview(data);
        }
      });
    } catch (error: any) {
      if (requestId !== overviewRequestRef.current || controller.signal.aborted) return;
      setOverview(null);
      setDefectOverview(null);
      setOverviewError(errorText(error, '项目概览暂时无法加载，请重试。'));
    } finally {
      if (requestId === overviewRequestRef.current && !controller.signal.aborted) {
        setOverviewLoading(false);
        setProjectSwitching(false);
      }
    }
  };

  useEffect(() => {
    const id = project?.id;
    if (!id) return;
    void loadOverview(id);
    return () => {
      overviewRequestRef.current += 1;
      overviewControllerRef.current?.abort();
    };
  }, [project?.id]);

  const refreshProjects = async () => {
    setProjectListLoading(true);
    try { await loadProjects(); } finally { setProjectListLoading(false); }
  };

  const selectProject = (item: Project) => {
    if (item.id === project?.id) return;
    setProjectSwitching(true);
    setOverview(null);
    setDefectOverview(null);
    setOverviewError('');
    // project.id 的 effect 是唯一加载入口，避免切换时 effect + 显式调用发两次请求。
    setProject(item);
  };

  const [saving, setSaving] = useState(false);

  const onSave = async (values: any) => {
    if (saving) return; // 提交中禁止重入：POST /projects 非幂等，双击会重复建项目
    setSaving(true);
    try {
      if (editing) await updateProject(editing.id, { ...values, endpoints: endpointDrafts.map((e, i) => ({ id: e.id, name: e.name.trim(), sort: i, enabled: e.enabled })) });
      else await createProject(values);
      setOpen(false);
      form.resetFields();
      const editingId = editing?.id;
      setEditing(null);
      await refreshProjects();
      const { data } = await listAllProjects();
      if (!editingId) setProject(data.find((item: Project) => item.name === values.name) || null);
      else if (project?.id === editingId) void loadOverview(editingId);
      message.success(editingId ? '项目已更新' : '项目已创建');
    } finally {
      setSaving(false);
    }
  };

  const loadProjectMembers = async (pid: number) => {
    const [members, roles, assignables] = await Promise.all([
      listProjectMembers(pid),
      listProjectRoles(pid),
      listProjectAssignableUsers(pid),
    ]);
    setMemberRows(members.data);
    setProjectRoles(roles.data);
    setAssignableUsers(assignables.data);
  };

  const openEdit = (item: Project) => {
    setEditing(item);
    form.setFieldsValue({ name: item.name, code: item.code, description: item.description });
    setEndpointDrafts([]);
    setNewEndpointName('');
    setMemberRows([]);
    setProjectRoles([]);
    setAssignableUsers([]);
    setMemberModalOpen(false);
    setMemberTarget(null);
    setOpen(true);
    listProjectDimensions(item.id, { includeDisabled: true }).then(({ data }) => {
      setEndpointDrafts((data.endpoints || []).map((e: any) => ({ id: Number(e.id), name: String(e.name), enabled: Number(e.enabled) !== 0 })));
    }).catch(() => undefined);
    if (canManageMembersOf(item)) void loadProjectMembers(item.id);
  };

  const closeMemberModal = () => {
    setMemberModalOpen(false);
    setMemberTarget(null);
    memberForm.resetFields();
  };

  const openAddMember = () => {
    setMemberTarget(null);
    memberForm.resetFields();
    memberForm.setFieldsValue({ tier: 'tester' });
    setMemberModalOpen(true);
  };

  const openEditMember = (row: ProjectMemberRow) => {
    setMemberTarget(row);
    memberForm.resetFields();
    const codes = row.roles.map((role) => role.code);
    const preset = codes.length === 1 && MEMBER_TIER_LABEL[codes[0]] ? codes[0] : '';
    memberForm.setFieldsValue(preset ? { tier: preset } : { tier: 'custom', role_codes: codes });
    setMemberModalOpen(true);
  };

  const saveMember = async (values: { user_id?: number; tier: string; role_codes?: string[] }) => {
    if (!editing) return;
    const roleCodes = values.tier === 'custom' ? (values.role_codes || []) : [values.tier];
    setMemberSaving(true);
    try {
      await addProjectMember(editing.id, { user_id: memberTarget?.user_id ?? values.user_id, role_codes: roleCodes });
      message.success(memberTarget ? '成员权限已更新' : '已添加项目成员');
      closeMemberModal();
      await loadProjectMembers(editing.id);
    } finally {
      setMemberSaving(false);
    }
  };

  const removeMember = async (row: ProjectMemberRow) => {
    if (!editing) return;
    await removeProjectMember(editing.id, row.user_id);
    message.success(`已移出成员「${row.display_name || row.username}」`);
    await loadProjectMembers(editing.id);
  };

  const moveEndpointDraft = (index: number, offset: -1 | 1) => {
    setEndpointDrafts((current) => {
      const next = [...current];
      const target = index + offset;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const createEndpointInDrawer = async () => {
    const name = newEndpointName.trim();
    if (!name || !editing) return;
    try {
      const { data } = await createProjectEndpoint(editing.id, name);
      setEndpointDrafts((current) => [...current, { id: Number(data.id), name, enabled: true }]);
      setNewEndpointName('');
      message.success(`已创建端「${name}」`);
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    }
  };

  const deleteEndpointInDrawer = async (endpoint: { id: number; name: string }) => {
    if (!editing) return;
    try {
      await deleteProjectEndpoint(editing.id, endpoint.id);
      setEndpointDrafts((current) => current.filter((item) => item.id !== endpoint.id));
      message.success(`已删除端「${endpoint.name}」`);
    } catch { /* 409 等错误由全局拦截器提示服务端 message */ }
  };

  const onStatus = async (item: Project, status: string) => {
    // 归档会使项目从切换器隐藏（半破坏性），必须确认；恢复是回退动作直接执行
    if (status === 'archived') {
      modal.confirm({
        title: `归档项目「${item.name}」？`,
        content: '归档后项目从切换器隐藏、不可再选中；可随时在项目列表「恢复」。',
        okText: '归档',
        cancelText: '取消',
        onOk: async () => {
          await patchProjectStatus(item.id, status);
          await refreshProjects();
          if (project?.id === item.id) void loadOverview(item.id);
          message.success('项目已归档');
        },
      });
      return;
    }
    await patchProjectStatus(item.id, status);
    await refreshProjects();
    if (project?.id === item.id) void loadOverview(item.id);
    message.success('项目已恢复');
  };

  const onDelete = async (item: Project) => {
    await deleteProject(item.id);
    if (project?.id === item.id) setProject(null);
    await refreshProjects();
    message.success('项目已删除');
  };

  const round = overview?.round_scope ?? overview?.execution ?? {};
  const projectScope = overview?.project_scope ?? {};
  const versionScope = overview?.version_scope ?? overview?.latest_version;
  const progress = round.total ? Math.round((round.executed / round.total) * 100) : 0;
  const riskCount = (overview?.work_items || []).filter((item: any) => item.severity === 'critical').length;
  const attentionCount = (overview?.work_items || []).filter((item: any) => item.severity !== 'critical').length;
  const health = riskCount ? '存在风险' : attentionCount ? '需要关注' : '状态健康';
  const healthColor = riskCount ? '#b93832' : attentionCount ? '#a96b13' : '#217a4b';
  const workItems = overview?.work_items || [];
  const defectStatusCounts = defectOverview?.by_status || {};
  const defectTotal = Object.values(defectStatusCounts).reduce((sum: number, value: any) => sum + Number(value || 0), 0);
  const defectClosed = Number(defectStatusCounts.closed || 0);
  const defectResolvedRate = defectTotal ? Math.round((defectClosed / defectTotal) * 1000) / 10 : 0;

  const filteredProjects = useMemo(() => projects.filter((item) => {
    const matchKeyword = !keyword.trim() || [item.name, item.code, item.description].filter(Boolean).join(' ').toLowerCase().includes(keyword.trim().toLowerCase());
    return matchKeyword && (statusFilter === 'all' || item.status === statusFilter);
  }), [projects, keyword, statusFilter]);

  const projectColumns = useMemo(() => [
    {
      title: '项目', dataIndex: 'name', fixed: 'left' as const, width: 260,
      sorter: (a: Project, b: Project) => a.name.localeCompare(b.name),
      render: (value: string, item: Project) => <button type="button" className="project-table-name" onClick={() => void selectProject(item)}>
        <Avatar size={28} icon={<ProjectOutlined />} />
        <span><b>{value}</b><small>{item.code || '未设置标识'}</small></span>
      </button>,
    },
    { title: '状态', dataIndex: 'status', width: 96, sorter: (a: Project, b: Project) => a.status.localeCompare(b.status), render: (value: string) => <Tag color={value === 'active' ? 'success' : 'default'}>{value === 'active' ? '活跃' : '已归档'}</Tag> },
    { title: '用例', dataIndex: 'case_count', width: 88, sorter: (a: any, b: any) => Number(a.case_count) - Number(b.case_count), render: (value: number) => <span className="mono">{value}</span> },
    { title: '版本', dataIndex: 'version_count', width: 88, sorter: (a: any, b: any) => Number(a.version_count) - Number(b.version_count), render: (value: number) => <span className="mono">{value}</span> },
    { title: '模块', dataIndex: 'module_count', width: 88, sorter: (a: any, b: any) => Number(a.module_count) - Number(b.module_count), render: (value: number) => <span className="mono">{value}</span> },
    { title: '最近活动', dataIndex: 'last_executed_at', width: 160, sorter: (a: any, b: any) => String(a.last_executed_at || '').localeCompare(String(b.last_executed_at || '')), render: (value: string) => value ? value.slice(0, 16) : <span className="muted">暂无执行</span> },
    canWrite ? {
      title: '操作', key: 'actions', width: 180, render: (_: any, item: Project) => <Space size={4}>
        <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(item)}>编辑</Button>
        <Button size="small" icon={item.status === 'active' ? <InboxOutlined /> : <RollbackOutlined />} onClick={() => void onStatus(item, item.status === 'active' ? 'archived' : 'active')}>{item.status === 'active' ? '归档' : '恢复'}</Button>
        {isSystemAdminUser && <DangerConfirm title="删除项目及其全部数据？" onConfirm={() => void onDelete(item)}><Button size="small" danger icon={<DeleteOutlined />} aria-label="删除项目" /></DangerConfirm>}
      </Space>,
    } : null,
  ].filter(Boolean), [canWrite, user?.role, project?.id]);


  const handleStartExecution = () => {
    if (round.id) {
      window.open(`/execute/${round.id}`, '_blank');
    } else if (versionScope?.id) {
      navigate(`/versions/${versionScope.id}`, { state: { openRound: true } });
    } else {
      message.info('请先创建版本');
    }
  };

  const handleExportReport = async () => {
    if (!versionScope?.id) {
      message.warning('请先创建版本');
      return;
    }
    const hideLoading = message.loading('正在生成报告...', 0);
    try {
      // AI 叙事 + WPS 烘焙目录，服务端预算 90-120s
      const { data } = await generateVersionStatsReport(versionScope.id, 'docx');
      const blob = await downloadServerFile(data.file);
      triggerDownload(blob, data.file);
      message.success('验收报告已生成');
    } catch {
      // 失败原因已由全局拦截器 toast，这里仅收口 loading
    } finally {
      hideLoading();
    }
  };

  return (
    <PageFrame className="projects-page" title="项目概览" actions={<Space wrap>
      {canWrite && project && <Button icon={<BugOutlined />} onClick={() => navigate('/defects?open_new=1')}>创建缺陷</Button>}
      {canWrite && project && <Button onClick={() => navigate('/cases?open_new=1')}>新建用例</Button>}
      {canWrite && project && <Button icon={<PlayCircleOutlined />} onClick={handleStartExecution}>发起执行</Button>}
      {project && <Button icon={<ReloadOutlined />} loading={overviewLoading} onClick={() => void loadOverview()}>刷新数据</Button>}
      {canWrite && project && <Button onClick={() => navigate('/requirements?open_create=1')}>新建需求</Button>}
      {canWrite && project && <Button onClick={() => navigate('/versions?open_create=1')}>创建版本</Button>}
      {canWrite && project && <Button onClick={() => setAutomationEnvironmentOpen(true)}>自动化环境</Button>}
      {canWrite && <Button type="primary" icon={<PlusOutlined />} onClick={() => { setEditing(null); form.resetFields(); setOpen(true); }}>新建项目</Button>}
    </Space>}>
      {!project ? (
        <WorkspaceSection><Empty description="选择或创建项目后，这里会显示质量状态、待办和执行入口" style={{ padding: '88px 0' }} /></WorkspaceSection>
      ) : overviewLoading && !overview ? (
        <WorkspaceSection><Skeleton active paragraph={{ rows: 10 }} /></WorkspaceSection>
      ) : overviewError ? (
        <WorkspaceSection><Alert type="error" showIcon message="概览加载失败" description={overviewError} action={<Button size="small" onClick={() => void loadOverview()}>重试</Button>} /></WorkspaceSection>
      ) : overview ? (
        <ProjectOverviewPanel
          project={project}
          overview={overview}
          defectOverview={defectOverview}
          health={health}
          healthColor={healthColor}
          projectScope={projectScope}
          versionScope={versionScope}
          round={round}
          progress={progress}
          riskCount={riskCount}
          attentionCount={attentionCount}
          workItems={workItems}
          defectTotal={defectTotal}
          defectResolvedRate={defectResolvedRate}
          projects={projects}
          canWrite={canWrite}
          projectSwitching={projectSwitching}
          projectsTableRef={projectsTableRef}
          selectProject={selectProject}
          setProjectSwitching={setProjectSwitching}
          setStatusFilter={setStatusFilter}
          handleExportReport={handleExportReport}
        />
      ) : null}

      <WorkspaceSection title={`全部项目 · ${filteredProjects.length}`} className="projects-table-section" extra={<Space size={8} wrap><Input.Search allowClear placeholder="搜索项目名称或标识" value={keyword} onChange={(event) => setKeyword(event.target.value)} style={{ width: 220 }} /><Select value={statusFilter} onChange={setStatusFilter} style={{ width: 110 }} options={[{ value: 'active', label: '活跃项目' }, { value: 'archived', label: '已归档' }, { value: 'all', label: '全部状态' }]} /><Button icon={<ReloadOutlined />} loading={projectListLoading} onClick={() => void refreshProjects()} /></Space>}>
        <div className="table-card projects-table-card" ref={projectsTableRef}><ResizableTable rowKey="id" size="middle" loading={projectListLoading || projectSwitching} dataSource={filteredProjects} columns={projectColumns as any} scroll={{ x: 980, y: projectsScrollY }} pagination={{ pageSize: 10, showSizeChanger: false }} rowClassName={(row: Project) => row.id === project?.id ? 'project-table-current' : ''} locale={{ emptyText: <Empty description="没有符合条件的项目" /> }} /></div>
      </WorkspaceSection>

      <Drawer title={editing ? '编辑项目' : '新建项目'} open={open} onClose={() => { setOpen(false); setEditing(null); form.resetFields(); }} width={440} destroyOnHidden extra={<Space><Button onClick={() => setOpen(false)}>取消</Button><Button type="primary" loading={saving} onClick={() => form.submit()}>保存</Button></Space>}>
        <Form form={form} className="project-drawer-form" layout="vertical" onFinish={onSave} style={{ marginTop: 16 }}><Form.Item name="name" label="项目名称" rules={[{ required: true, message: '请输入项目名称' }]}><Input placeholder="如：星测商城-运营端" /></Form.Item><Form.Item name="code" label="项目标识"><Input placeholder="如：XCSB-ADMIN" /></Form.Item><Form.Item name="description" label="项目说明"><Input.TextArea rows={4} placeholder="如：面向院区的预约运营端" /></Form.Item></Form>
        {editing && (
          <div className="project-drawer-block">
            <div className="project-drawer-block-head">
              <div className="project-drawer-block-title">端管理 <em>{endpointDrafts.length} 个</em></div>
            </div>
            <div className="project-drawer-block-hint">顺序即涉及端下拉顺序；停用后从选择器隐藏；被用例或执行记录引用的端不能删除。</div>
            <div className="project-drawer-rows">
              {endpointDrafts.map((endpoint, index) => (
                <div key={endpoint.id} className="project-endpoint-row">
                  <Input
                    value={endpoint.name}
                    aria-label={`端名称 ${index + 1}`}
                    onChange={(e) => setEndpointDrafts((current) => current.map((item) => item.id === endpoint.id ? { ...item, name: e.target.value } : item))}
                  />
                  <Switch size="small" checked={endpoint.enabled} aria-label={`端 ${index + 1} 启用状态`} onChange={(checked: boolean) => setEndpointDrafts((current) => current.map((item) => item.id === endpoint.id ? { ...item, enabled: checked } : item))} />
                  <div className="project-endpoint-actions">
                    <Button size="small" type="text" icon={<ArrowUpOutlined />} aria-label={`将端「${endpoint.name}」上移`} disabled={index === 0} onClick={() => moveEndpointDraft(index, -1)} />
                    <Button size="small" type="text" icon={<ArrowDownOutlined />} aria-label={`将端「${endpoint.name}」下移`} disabled={index === endpointDrafts.length - 1} onClick={() => moveEndpointDraft(index, 1)} />
                    <DangerConfirm title={`删除端「${endpoint.name}」？删除后不可恢复。`} onConfirm={() => void deleteEndpointInDrawer(endpoint)}>
                      <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={`删除端「${endpoint.name}」`} />
                    </DangerConfirm>
                  </div>
                </div>
              ))}
              {!endpointDrafts.length && <div className="project-drawer-empty">暂无端，先新建一个端再继续。</div>}
            </div>
            <div className="project-endpoint-create">
              <Input size="small" value={newEndpointName} onChange={(e) => setNewEndpointName(e.target.value)} placeholder="新端名称，如：小程序端" onPressEnter={() => void createEndpointInDrawer()} />
              <Button size="small" icon={<PlusOutlined />} disabled={!newEndpointName.trim()} onClick={() => void createEndpointInDrawer()}>新建端</Button>
            </div>
          </div>
        )}
        {editing && canManageMembersOf(editing) && (
          <div className="project-drawer-block">
            <div className="project-drawer-block-head">
              <div className="project-drawer-block-title">成员与权限 <em>{memberRows.length} 人</em></div>
              <Button size="small" icon={<PlusOutlined />} onClick={openAddMember}>添加成员</Button>
            </div>
            <div className="project-drawer-rows">
              {memberRows.map((row) => {
                const isSelf = row.user_id === user?.id;
                const memberName = row.display_name || row.username;
                return (
                  <div key={row.user_id} className="project-member-row">
                    <div className="project-member-main">
                      <div className="project-member-identity">
                        <b title={memberName}>{memberName}</b>
                        <span className="muted" title={row.username}>{row.username}{isSelf ? '（你）' : ''}</span>
                        {row.status === 'disabled' && <span className="project-member-status">已禁用</span>}
                      </div>
                      <div className="project-member-roles">
                        {row.roles.map((role) => (
                          <span key={role.code} className={`project-member-role${MEMBER_TIER_CLASS[role.code] || ''}`}>
                            {MEMBER_TIER_LABEL[role.code] || role.name}
                          </span>
                        ))}
                        {!row.roles.length && <span className="muted">未分配权限</span>}
                      </div>
                    </div>
                    <div className="project-member-actions">
                      <Button size="small" type="text" icon={<EditOutlined />} aria-label={`调整「${memberName}」的权限`} disabled={isSelf} onClick={() => openEditMember(row)} />
                      <DangerConfirm title={`将「${memberName}」移出项目？移出后将无法访问本项目。`} onConfirm={() => void removeMember(row)}>
                        <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={`将「${memberName}」移出项目`} disabled={isSelf} />
                      </DangerConfirm>
                    </div>
                  </div>
                );
              })}
              {!memberRows.length && <div className="project-drawer-empty">暂无成员。非成员不可见本项目，添加后立即生效。</div>}
            </div>
          </div>
        )}
      </Drawer>
      <Modal
        title={memberTarget ? `调整「${memberTarget.display_name || memberTarget.username}」的权限` : '添加项目成员'}
        open={memberModalOpen}
        onCancel={closeMemberModal}
        onOk={() => memberForm.submit()}
        confirmLoading={memberSaving}
        width={420}
        destroyOnHidden
      >
        <Form form={memberForm} layout="vertical" onFinish={saveMember} style={{ marginTop: 16 }}>
          {!memberTarget && (
            <Form.Item name="user_id" label="选择用户" rules={[{ required: true, message: '请选择要添加的用户' }]}>
              <Select
                showSearch
                optionFilterProp="label"
                placeholder="搜索姓名或用户名"
                options={assignableUsers
                  .filter((candidate) => !memberRows.some((row) => row.user_id === candidate.id))
                  .map((candidate) => ({ value: candidate.id, label: `${candidate.display_name || candidate.username}（${candidate.username}）` }))}
              />
            </Form.Item>
          )}
          <Form.Item name="tier" label="权限档位" rules={[{ required: true, message: '请选择权限档位' }]}>
            <Radio.Group style={{ display: 'grid', gap: 8 }}>
              {MEMBER_TIERS.map((tier) => (
                <Radio key={tier.value} value={tier.value} className="member-tier-radio">
                  <span>
                    <b>{tier.label}</b>
                    <br />
                    <span className="muted" style={{ fontSize: 12 }}>{tier.hint}</span>
                  </span>
                </Radio>
              ))}
            </Radio.Group>
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, next) => prev.tier !== next.tier}>
            {({ getFieldValue }) => getFieldValue('tier') === 'custom' && (
              <Form.Item name="role_codes" label="项目角色" rules={[{ required: true, message: '至少选择一个项目角色' }]}>
                <Select mode="multiple" placeholder="选择一个或多个项目角色（权限取并集）" options={projectRoles.map((role) => ({ value: role.code, label: role.name }))} />
              </Form.Item>
            )}
          </Form.Item>
        </Form>
      </Modal>
      <AutomationEnvironmentManager projectId={project?.id} open={automationEnvironmentOpen} onClose={() => setAutomationEnvironmentOpen(false)} />
    </PageFrame>
  );
}
