/** AI 工作台：Skills 标签页。 */
import { useEffect, useState } from 'react';
import { App as AntApp, Button, Empty, Form, Input, List, Modal, Select, Space, Switch, Tag, Upload } from 'antd';
import { ImportOutlined, PlusOutlined } from '@ant-design/icons';
import { createSkill, deleteSkill, importSkills, listSkills, updateSkill } from '../../../entities/ai';
import { useStore } from '../../../entities/session';
import { DangerConfirm } from '../../../shared/ui';

export default function AiSkillsTab() {
  const { project } = useStore();
  const { message } = AntApp.useApp();
  /* ---------- Skills ---------- */
  const [skills, setSkills] = useState<any[]>([]);
  const [skillOpen, setSkillOpen] = useState(false);
  const [savingSkill, setSavingSkill] = useState(false);
  const [skillForm] = Form.useForm();

  const loadSkills = async () => {
    const { data } = await listSkills(project?.id);
    setSkills(data);
  };

  useEffect(() => { loadSkills(); }, [project?.id]);

  const saveSkill = async () => {
    if (savingSkill) return;
    const values = await skillForm.validateFields();
    setSavingSkill(true);
    try {
      if (values.id) {
        await updateSkill(values.id, values);
      } else {
        await createSkill({ ...values, project_id: project?.id });
      }
      message.success('已保存');
      setSkillOpen(false);
      skillForm.resetFields();
      loadSkills();
    } finally {
      setSavingSkill(false);
    }
  };

  const importSkill = async (files: File[]) => {
    const form = new FormData();
    files.forEach((file) => form.append('files', file));
    if (project?.id) form.append('project_id', String(project.id));
    await importSkills(form);
    message.success('Skill 已导入');
    loadSkills();
  };


      <Modal title={skillForm.getFieldValue('id') ? '编辑 Skill' : '创建 Skill'} open={skillOpen}
        confirmLoading={savingSkill} onCancel={() => setSkillOpen(false)} onOk={saveSkill} width={760} destroyOnHidden>
        <Form form={skillForm} layout="vertical" style={{ marginTop: 16 }}>
          <Form.Item name="id" hidden><Input /></Form.Item>
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="如：接口用例生成规范" />
          </Form.Item>
          <Form.Item name="description" label="描述（何时触发该 Skill）">
            <Input placeholder="如：当用户要求生成接口测试用例时遵循" />
          </Form.Item>
          <Form.Item name="scope" label="生效范围" initialValue="global">
            <Select options={[{ value: 'global', label: '全局' }, { value: 'project', label: '当前项目' }]} />
          </Form.Item>
          <Form.Item name="content" label="指令内容" rules={[{ required: true, message: '请输入指令内容' }]}>
            <Input.TextArea rows={8} placeholder="写清 AI 需要遵循的规则、输出格式、示例等" />
          </Form.Item>
        </Form>
      </Modal>
  return (
<div className="ai-tab-body">
                <div className="ai-tab-header">
                  <Space style={{ marginInlineStart: 'auto' }}>
                    <Upload accept=".md,.yaml,.yml,.txt,.json,.js,.ts,.py,.sh" directory multiple showUploadList={false}
                      beforeUpload={(file, fileList) => { if (file === fileList[fileList.length - 1]) void importSkill(fileList as File[]); return false; }}>
                      <Button icon={<ImportOutlined />}>导入 Skill 包</Button>
                    </Upload>
                    <Button type="primary" icon={<PlusOutlined />} onClick={() => { skillForm.resetFields(); setSkillOpen(true); }}>创建 Skill</Button>
                  </Space>
                </div>
                <div className="card-panel" style={{ padding: 16 }}>
                  {!skills.length ? (
                    <Empty description="还没有 Skills，可导入 Claude/OpenCode 的 Skill 文件或手动创建" style={{ padding: 30 }} />
                  ) : (
                    <List
                      dataSource={skills}
                      renderItem={(s: any) => (
                        <List.Item
                          actions={[
                            <Switch key="sw" size="small" checked={Boolean(s.enabled)}
                              onChange={async (v: any) => { await updateSkill(s.id, { ...s, enabled: v }); loadSkills(); }} />,
                            <Button key="e" size="small" type="link" onClick={() => { skillForm.setFieldsValue(s); setSkillOpen(true); }}>编辑</Button>,
                            <DangerConfirm key="d" title="删除该 Skill？" onConfirm={async () => { await deleteSkill(s.id); loadSkills(); }}>
                              <Button size="small" type="link" danger>删除</Button>
                            </DangerConfirm>,
                          ]}
                        >
                          <List.Item.Meta
                            title={<Space><b>{s.name}</b><Tag>{s.scope === 'global' ? '全局' : '项目'}</Tag>{s.files?.length > 0 && <Tag color="blue">{s.files.length} 个文件</Tag>}</Space>}
                            description={<div className="text-ellipsis" style={{ maxWidth: 600 }}>{s.description || s.content.slice(0, 100)}{s.files?.length > 1 ? ` · ${s.files.map((f: any) => f.path).join('、')}` : ''}</div>}
                          />
                        </List.Item>
                      )}
                    />
                  )}
                </div>
              </div>
  );
}
