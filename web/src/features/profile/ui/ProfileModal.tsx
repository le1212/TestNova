/** 左下角账号菜单的「个人中心」弹窗：档案区（账号/角色/项目）+ 修改显示名 + 折叠的修改密码区。 */
import { useEffect, useState } from 'react';
import { App as AntApp, Collapse, Form, Input, Modal, Tag } from 'antd';
import { changePassword, getProfile, updateProfile } from '../../../entities/settings';
import { errorText } from '../../../shared/lib/errorText';
import { useStore } from '../../../entities/session';
import { UserAvatar } from '../../../shared/ui';

const ROLE_LABEL: Record<string, string> = { admin: '管理员', member: '成员', readonly: '只读' };

export default function ProfileModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = AntApp.useApp();
  const user = useStore((s) => s.user);
  const setUser = useStore((s) => s.setUser);
  const [form] = Form.useForm();
  const [profile, setProfile] = useState<any>(null);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    getProfile().then(({ data }) => setProfile(data)).catch(() => setProfile(null));
  }, [open, form, user?.display_name]);

  const onFinish = async (values: any) => {
    const displayName = (values.display_name || '').trim();
    const changingPassword = Boolean(values.old_password || values.new_password || values.confirm_password);
    if (changingPassword) {
      if (!values.old_password) { message.error('修改密码需填写原密码'); return; }
      if (!values.new_password || values.new_password.length < 6) { message.error('新密码至少 6 位'); return; }
      if (!values.confirm_password) { message.error('请再次输入新密码'); return; }
      if (values.new_password !== values.confirm_password) { message.error('两次输入的新密码不一致'); return; }
    }
    let displayNameUpdated = false;
    // 校验全部通过后才置 saving：上面的早 return 分支（缺字段/不一致）不经过 finally，
    // 若提前置 true 会悬挂 loading。onOk 里已先置 true，这里同步兜底两处时序。
    setSaving(true);
    try {
      const { data } = await updateProfile({ display_name: displayName });
      displayNameUpdated = true;
      if (changingPassword) await changePassword({ old_password: values.old_password, new_password: values.new_password });
      if (user) setUser({ ...user, display_name: data.display_name || displayName });
      message.success(changingPassword ? '个人信息与密码已更新' : '个人信息已更新');
      onClose();
    } catch (error: any) {
      // 两步提交：显示名已生效但密码失败时，如实告知部分成功，不让用户误以为全部回滚
      if (displayNameUpdated && changingPassword) {
        message.error(errorText(error, '显示名已更新，但密码修改失败，请重试密码部分'));
        form.setFieldsValue({ display_name: undefined, old_password: '', new_password: '', confirm_password: '' });
      } else {
        message.error(errorText(error, '保存失败'));
      }
    } finally {
      setSaving(false);
    }
  };

  const [saving, setSaving] = useState(false);
  const displayName = profile?.display_name || user?.display_name || user?.username || 'U';
  const roleKey = profile?.role || user?.role || 'member';

  return (
    <Modal
      title="个人中心"
      open={open}
      onCancel={onClose}
      onOk={() => form.submit()}
      confirmLoading={saving}
      okText="保存"
      destroyOnHidden
      width={460}
    >
      <div className="profile-hero">
        <UserAvatar name={displayName} size={48} />
        <div className="profile-hero-body">
          <div className="profile-hero-name">
            <strong>{displayName}</strong>
            <Tag color={roleKey === 'admin' ? 'blue' : 'default'} style={{ marginInlineEnd: 0 }}>{ROLE_LABEL[roleKey] || roleKey}</Tag>
          </div>
          <div className="profile-hero-meta">
            @{profile?.username || user?.username || '-'}
            {profile?.created_at ? ` · 加入 ${String(profile.created_at).slice(0, 10)}` : ''}
            {Number.isFinite(Number(profile?.project_count)) ? ` · 参与 ${profile.project_count} 个项目` : ''}
          </div>
        </div>
      </div>
      <Form form={form} layout="vertical" onFinish={onFinish}
        initialValues={{ display_name: user?.display_name || user?.username || '' }}>
        <Form.Item name="display_name" label="显示名"
          extra="用于通知、评论与记录中的展示名；密码与账号不受影响"
          rules={[{ required: true, message: '请输入显示名' }, { max: 50, message: '显示名不超过 50 字' }]}>
          <Input placeholder="用于通知与记录中的展示名" />
        </Form.Item>
        <Collapse
          ghost
          items={[{
            key: 'password',
            label: '修改密码',
            extra: <span style={{ color: '#8c93a1', fontSize: 12 }}>不改请保持折叠</span>,
            children: (
              <>
                <Form.Item name="old_password" label="原密码">
                  <Input.Password autoComplete="current-password" />
                </Form.Item>
                <Form.Item name="new_password" label="新密码" rules={[{ min: 6, message: '新密码至少 6 位' }]}>
                  <Input.Password autoComplete="new-password" placeholder="至少 6 位" />
                </Form.Item>
                <Form.Item name="confirm_password" label="确认新密码" dependencies={['new_password']}
                  rules={[({ getFieldValue }) => ({
                    validator: (_rule, value) => (!value || value === getFieldValue('new_password')
                      ? Promise.resolve()
                      : Promise.reject(new Error('两次输入的新密码不一致'))),
                  })]}>
                  <Input.Password autoComplete="new-password" />
                </Form.Item>
              </>
            ),
          }]}
        />
      </Form>
    </Modal>
  );
}
