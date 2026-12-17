/**
 * 组织协作页（对标 MeterSphere「组织管理」页）：
 * - 组织列表（项目数/成员数统计）+ 新建/编辑/删除（系统管理员）
 * - 组织详情抽屉：成员管理（整组覆盖写）+ 项目归属调整
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button, Empty, Form, Input, Modal, Popconfirm, Select, Space, Table, Tooltip, message,
} from 'antd';
import { ApartmentOutlined, DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useStore, type Org, type Project } from '../entities/session';
import { addOrganizationMembers, assignProjectToOrganization, createOrganization, deleteOrganization, getOrganization, listOrganizationAssignableUsers, listOrganizationMembers, listOrganizationRoles, listOrganizations, removeOrganizationMember, updateOrganization, updateOrganizationMember } from '../entities/organization';
import { isSystemAdmin } from '../shared/lib/permissions';
import { PageFrame, WorkspaceSection } from '../shared/ui';
import {
  OrganizationDetailDrawer,
  OrganizationMemberModal,
  type AssignableUser,
  type OrgMember,
  type OrgRole,
  type OrgRow,
} from '../features/organization-management';
import '../styles/organizations.css';
import { errorText } from '../shared/lib/errorText';

export default function Organizations() {
  const user = useStore((state) => state.user);
  const setOrg = useStore((state) => state.setOrg);
  const loadProjects = useStore((state) => state.loadProjects);
  const [orgs, setOrgs] = useState<OrgRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<OrgRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [detailOrg, setDetailOrg] = useState<OrgRow | null>(null);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [projects, setProjects] = useState<Array<Project & { member_count?: number }>>([]);
  const [assignable, setAssignable] = useState<AssignableUser[]>([]);
  const [roles, setRoles] = useState<OrgRole[]>([]);
  const [memberModalOpen, setMemberModalOpen] = useState(false);
  /** 弹窗模式：existing=单成员改角色（复用整组覆盖写），batch=批量添加（多人 + 单角色） */
  const [editingMember, setEditingMember] = useState<OrgMember | null>(null);
  const [batchUserIds, setBatchUserIds] = useState<number[]>([]);
  const [memberRoleCodes, setMemberRoleCodes] = useState<string[]>([]);
  const [projectAssignOpen, setProjectAssignOpen] = useState(false);
  const [assignProjectId, setAssignProjectId] = useState<number | null>(null);
  const [form] = Form.useForm();
  const [isAdmin] = useState(() => isSystemAdmin(user));

  const loadOrgs = useCallback(async () => {
    setLoading(true);
    try {
      const response = await listOrganizations();
      setOrgs(response.data.organizations || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadOrgs(); }, [loadOrgs]);

  const loadDetail = useCallback(async (org: OrgRow) => {
    setDetailOrg(org);
    const [detailResponse, rolesResponse] = await Promise.all([
      getOrganization(org.id),
      listOrganizationRoles(org.id),
    ]);
    setMembers([]);
    setProjects(detailResponse.data.projects || []);
    setRoles(rolesResponse.data.roles || []);
    try {
      const membersResponse = await listOrganizationMembers(org.id);
      setMembers(membersResponse.data.members || []);
    } catch {
      // 无成员管理权限时成员区空态展示，项目归属不受影响
    }
    if (isAdmin) {
      try {
        const usersResponse = await listOrganizationAssignableUsers(org.id);
        setAssignable(usersResponse.data.users || []);
      } catch { /* 同上 */ }
    }
  }, [isAdmin]);

  const saveOrg = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      if (editing) {
        await updateOrganization(editing.id, values);
        message.success('组织已更新');
      } else {
        await createOrganization(values);
        message.success('组织已创建');
      }
      setEditorOpen(false);
      await loadOrgs();
      await loadProjects();
    } finally {
      setSaving(false);
    }
  };

  const removeOrg = async (org: OrgRow) => {
    try {
      await deleteOrganization(org.id);
      message.success('组织已删除');
      await loadOrgs();
      await loadProjects();
    } catch (error: any) {
      message.error(errorText(error, '删除失败'));
    }
  };

  const openMemberModal = (member: OrgMember | null) => {
    if (member) {
      setEditingMember(member);
      setBatchUserIds([]);
      setMemberRoleCodes((member.role_codes || '').split(',').filter(Boolean));
    } else {
      setEditingMember(null);
      setBatchUserIds([]);
      // 默认选中第一个角色：组织场景下成员至少要有「组织管理员」这一基础角色，
      // 预置默认值省掉一次必选校验往返（对标后台管理添加成员的默认角色勾选）
      setMemberRoleCodes(roles.length ? [roles[0].code] : []);
    }
    setMemberModalOpen(true);
  };

  const saveMember = async () => {
    if (!detailOrg) return;
    if (!memberRoleCodes.length) {
      message.warning('请选择组织角色');
      return;
    }
    if (editingMember) {
      await updateOrganizationMember(detailOrg.id, editingMember.user_id, memberRoleCodes);
      message.success(`${editingMember.display_name || editingMember.username} 的角色已更新`);
    } else {
      if (!batchUserIds.length) {
        message.warning('请选择要添加的成员');
        return;
      }
      const { data } = await addOrganizationMembers(detailOrg.id, {
        user_ids: batchUserIds,
        role_code: memberRoleCodes[0],
      });
      // 逐人幂等写入；已在组织里的成员不会重复添加，明确反馈数量避免用户猜
      const added = Number(data?.added ?? 0);
      const unchanged = Number(data?.unchanged ?? 0);
      const roleName = String(data?.role_name || '成员');
      message.success(unchanged > 0
        ? `已添加 ${added} 名成员为${roleName}；${unchanged} 名已在组织中，未重复添加`
        : `已添加 ${added} 名成员为${roleName}`);
    }
    setMemberModalOpen(false);
    await loadDetail(detailOrg);
    await loadOrgs();
  };

  // Modal onOk 接 Promise：antd 自动转 confirmLoading（此前 void 丢弃 Promise，按钮无反馈）
  const saveMemberForModal = async () => {
    try {
      await saveMember();
    } catch (error: any) {
      message.error(errorText(error, '成员保存失败，请重试'));
    }
  };

  const removeMember = async (member: OrgMember) => {
    if (!detailOrg) return;
    await removeOrganizationMember(detailOrg.id, member.user_id);
    message.success('成员已移出组织');
    await loadDetail(detailOrg);
    await loadOrgs();
  };

  const assignProject = async () => {
    if (!detailOrg || !assignProjectId) return;
    await assignProjectToOrganization(detailOrg.id, assignProjectId);
    message.success('项目归属已调整');
    setProjectAssignOpen(false);
    setAssignProjectId(null);
    await loadDetail(detailOrg);
    await loadOrgs();
    await loadProjects();
  };

  const orgColumns = [
    {
      title: '组织', dataIndex: 'name', width: 220,
      render: (value: string, record: OrgRow) => (
        <Space size={8}>
          <ApartmentOutlined style={{ color: 'var(--ink-muted)' }} />
          <a onClick={() => void loadDetail(record)}>{value}</a>
        </Space>
      ),
    },
    {
      title: '项目 / 成员', key: 'scale', width: 110, align: 'center' as const,
      render: (_: unknown, record: OrgRow) => (
        <span className="org-scale"><b>{record.project_count}</b> 项目 · <b>{record.member_count}</b> 成员</span>
      ),
    },
    { title: '描述', dataIndex: 'description', ellipsis: true, render: (value: string) => value || <span className="muted">未填写</span> },
    {
      title: '', key: 'actions', width: 96,
      render: (_: unknown, record: OrgRow) => (
        <Space size={4}>
          <Tooltip title="编辑"><Button type="text" size="small" icon={<EditOutlined />} onClick={() => { setEditing(record); form.setFieldsValue({ name: record.name, code: record.code, description: record.description }); setEditorOpen(true); }} /></Tooltip>
          <Popconfirm title={`删除组织「${record.name}」？需先迁出全部项目。`} onConfirm={() => void removeOrg(record)}>
            <Tooltip title="删除"><Button type="text" size="small" danger icon={<DeleteOutlined />} disabled={!isAdmin} /></Tooltip>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <PageFrame
      title="组织协作"
      actions={(
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void loadOrgs()}>刷新</Button>
          {isAdmin && <Button type="primary" icon={<PlusOutlined />} onClick={() => { setEditing(null); form.setFieldsValue({ name: '', code: '', description: '' }); setEditorOpen(true); }}>新建组织</Button>}
        </Space>
      )}
    >
      <WorkspaceSection title={`组织（${orgs.length}）`}>
        <Table
          rowKey="id" size="small" loading={loading}
          columns={orgColumns} dataSource={orgs}
          pagination={false}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无组织" /> }}
        />
      </WorkspaceSection>

      <OrganizationDetailDrawer
        detailOrg={detailOrg}
        projects={projects}
        members={members}
        isAdmin={isAdmin}
        onClose={() => setDetailOrg(null)}
        onAssignOpen={() => setProjectAssignOpen(true)}
        onAddMember={() => openMemberModal(null)}
        onEditMember={(member) => openMemberModal(member)}
        onRemoveMember={(member) => void removeMember(member)}
      />

      <Modal
        title={editing ? '编辑组织' : '新建组织'}
        open={editorOpen} onCancel={() => setEditorOpen(false)}
        onOk={() => void saveOrg()} confirmLoading={saving} destroyOnClose
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="组织名称" rules={[{ required: true, message: '请输入组织名称' }]}>
            <Input placeholder="如：星测商城" />
          </Form.Item>
          <Form.Item name="code" label="编码" extra="用于接口与脚本中稳定引用">
            <Input placeholder="如 XCSB-ORG" />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={2} placeholder="如：数据平台部" />
          </Form.Item>
        </Form>
      </Modal>

      <OrganizationMemberModal
        open={memberModalOpen}
        editingMember={editingMember}
        roles={roles}
        memberRoleCodes={memberRoleCodes}
        onRoleCodesChange={setMemberRoleCodes}
        assignable={assignable}
        batchUserIds={batchUserIds}
        onBatchUserIdsChange={setBatchUserIds}
        onClose={() => setMemberModalOpen(false)}
        onSave={() => void saveMemberForModal()}
      />

      <Modal
        title={`移入项目到「${detailOrg?.name ?? ''}」`}
        open={projectAssignOpen} onCancel={() => setProjectAssignOpen(false)}
        onOk={() => void assignProject()} destroyOnClose
      >
        <Select
          showSearch optionFilterProp="label" placeholder="选择要移入的项目"
          style={{ width: '100%' }}
          value={assignProjectId}
          options={projects.map((project) => ({ value: project.id, label: project.name }))}
          onChange={setAssignProjectId}
        />
      </Modal>
    </PageFrame>
  );
}
