/** 组织详情抽屉与成员角色弹窗（纯展示，状态与请求由页面注入）。 */
import { Button, Drawer, Empty, Form, Modal, Popconfirm, Radio, Select, Space } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import type { Project } from '../../../entities/session';
import type { AssignableUser, OrgMember, OrgRole, OrgRow } from '../model/types';

interface DetailDrawerProps {
  detailOrg: OrgRow | null;
  projects: Array<Project & { member_count?: number }>;
  members: OrgMember[];
  isAdmin: boolean;
  onClose: () => void;
  onAssignOpen: () => void;
  onAddMember: () => void;
  onEditMember: (member: OrgMember) => void;
  onRemoveMember: (member: OrgMember) => void;
}

export function OrganizationDetailDrawer({
  detailOrg,
  projects,
  members,
  isAdmin,
  onClose,
  onAssignOpen,
  onAddMember,
  onEditMember,
  onRemoveMember,
}: DetailDrawerProps) {
  return (
    <Drawer
      title={detailOrg ? detailOrg.name : '组织详情'}
      width={640} open={Boolean(detailOrg)} onClose={onClose}
      destroyOnClose
    >
      {detailOrg && (
        <div className="org-detail">
          <div className="org-detail-meta">
            {detailOrg.code && <span className="org-detail-code">{detailOrg.code}</span>}
            {detailOrg.description && <span className="org-detail-desc">{detailOrg.description}</span>}
          </div>

          <section className="org-detail-block">
            <div className="org-detail-block-head">
              <h4>项目 <span className="org-detail-count">{projects.length}</span></h4>
              {isAdmin && <Button size="small" icon={<PlusOutlined />} onClick={onAssignOpen}>移入项目</Button>}
            </div>
            {projects.length ? (
              <ul className="org-detail-list">
                {projects.map((project) => (
                  <li key={project.id} className="org-detail-row">
                    <span className="org-detail-row-name" title={project.name}>{project.name}</span>
                    <span className={`org-status${project.status === 'active' ? '' : ' is-archived'}`}>{project.status === 'active' ? '进行中' : '已归档'}</span>
                    <span className="org-detail-row-count">{project.member_count ?? 0} 成员</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="组织下暂无项目" />
            )}
          </section>

          <section className="org-detail-block">
            <div className="org-detail-block-head">
              <h4>成员 <span className="org-detail-count">{members.length}</span></h4>
              {isAdmin && <Button size="small" icon={<PlusOutlined />} onClick={onAddMember}>添加成员</Button>}
            </div>
            {members.length ? (
              <ul className="org-detail-list">
                {members.map((member) => (
                  <li key={member.user_id} className="org-detail-row">
                    <span className="org-detail-row-name" title={member.display_name || member.username}>{member.display_name || member.username}</span>
                    <span className="org-detail-row-role">{(member.role_names || '').split(',').filter(Boolean).join('、') || '未分配'}</span>
                    <span className="org-detail-row-actions">
                      <Button type="link" size="small" onClick={() => onEditMember(member)}>编辑</Button>
                      <Popconfirm title={`将「${member.display_name || member.username}」移出组织？`} onConfirm={() => onRemoveMember(member)}>
                        <Button type="link" size="small" danger>移出</Button>
                      </Popconfirm>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={isAdmin ? '暂无成员，点击右上角添加' : '无成员管理权限，联系组织管理员'} />
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}

interface MemberModalProps {
  open: boolean;
  editingMember: OrgMember | null;
  roles: OrgRole[];
  memberRoleCodes: string[];
  onRoleCodesChange: (_codes: string[]) => void;
  assignable: AssignableUser[];
  batchUserIds: number[];
  onBatchUserIdsChange: (_ids: number[]) => void;
  onClose: () => void;
  onSave: () => void;
}

export function OrganizationMemberModal({
  open,
  editingMember,
  roles,
  memberRoleCodes,
  onRoleCodesChange,
  assignable,
  batchUserIds,
  onBatchUserIdsChange,
  onClose,
  onSave,
}: MemberModalProps) {
  return (
    <Modal
      title={editingMember ? `设置角色：${editingMember.display_name || editingMember.username}` : '添加成员'}
      open={open} onCancel={onClose}
      okText={editingMember ? '保存' : '添加'}
      onOk={onSave} destroyOnClose
    >
      {editingMember ? (
        <Form layout="vertical">
          <Form.Item label="组织角色">
            <Radio.Group
              value={memberRoleCodes[0]}
              onChange={(event) => onRoleCodesChange([event.target.value])}
              options={roles.map((role) => ({ value: role.code, label: role.name }))}
            />
            {roles.length === 1 && <div className="org-role-hint">{roles[0].description}</div>}
          </Form.Item>
        </Form>
      ) : (
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <Select
            mode="multiple"
            showSearch
            // 自定义过滤：optionFilterProp 对含中文+括号的拼接 label 匹配体验差，按姓名/用户名双字段过滤
            filterOption={(input, option) => {
              const user = assignable.find((candidate) => candidate.id === option?.value);
              if (!user) return false;
              const keyword = input.trim().toLowerCase();
              return !keyword
                || user.display_name.toLowerCase().includes(keyword)
                || user.username.toLowerCase().includes(keyword);
            }}
            placeholder="搜索并选择成员（可多选）"
            style={{ width: '100%' }}
            value={batchUserIds}
            options={assignable.map((candidate) => ({
              value: candidate.id,
              label: `${candidate.display_name || candidate.username}（@${candidate.username}）`,
            }))}
            onChange={onBatchUserIdsChange}
          />
          <div className="org-role-pick">
            <div className="org-role-pick-label">组织角色</div>
            <Radio.Group
              value={memberRoleCodes[0]}
              onChange={(event) => onRoleCodesChange([event.target.value])}
              options={roles.map((role) => ({ value: role.code, label: role.name }))}
            />
            {roles.length === 1 && <div className="org-role-hint">{roles[0].description}</div>}
          </div>
          <div className="org-batch-preview">
            {batchUserIds.length
              ? `将为 ${batchUserIds.length} 名成员授予「${roles.find((role) => role.code === memberRoleCodes[0])?.name || ''}」角色`
              : '尚未选择成员'}
          </div>
        </Space>
      )}
    </Modal>
  );
}
