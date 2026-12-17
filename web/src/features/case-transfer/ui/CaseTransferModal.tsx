import { useEffect, useMemo, useState } from 'react';
import { App as AntApp, Button, Form, Modal, Select, Space } from 'antd';
import { errorText } from '../../../shared/lib/errorText';
import { useStore } from '../../../entities/session';
import { fetchProjectModules, transferCases } from '../api/transferClient';

interface Props {
  caseIds: number[];
  sourceProjectId: number;
  open: boolean;
  onClose: () => void;
  onDone: (mode: 'copy' | 'move') => void;
}

export default function CaseTransferModal({ caseIds, sourceProjectId, open, onClose, onDone }: Props) {
  const { message, modal } = AntApp.useApp();
  const projects = useStore((state) => state.projects);
  const [mode, setMode] = useState<'copy' | 'move'>('copy');
  const [targetProjectId, setTargetProjectId] = useState<number>();
  const [targetModuleId, setTargetModuleId] = useState<number>();
  const [modules, setModules] = useState<any[]>([]);
  const [saving, setSaving] = useState(false);

  const targetProjects = useMemo(
    () => projects.filter((project) => project.id !== sourceProjectId && project.status === 'active'),
    [projects, sourceProjectId],
  );

  useEffect(() => {
    if (!open) return;
    setMode('copy');
    setTargetProjectId(undefined);
    setTargetModuleId(undefined);
    setModules([]);
  }, [open, caseIds]);

  useEffect(() => {
    if (!targetProjectId) {
      setModules([]);
      setTargetModuleId(undefined);
      return;
    }
    fetchProjectModules(targetProjectId).then((data) => setModules(data || [])).catch(() => setModules([]));
  }, [targetProjectId]);

  const transfer = async () => {
    if (!targetProjectId || !caseIds.length) return;
    setSaving(true);
    try {
      await transferCases({
        case_ids: caseIds,
        target_project_id: targetProjectId,
        target_module_id: targetModuleId || null,
        mode,
      });
      message.success(mode === 'copy' ? `已复制 ${caseIds.length} 条用例` : `已移动 ${caseIds.length} 条用例`);
      onClose();
      onDone(mode);
    } catch (error: any) {
      message.error(errorText(error, '跨项目操作失败'));
    } finally {
      setSaving(false);
    }
  };

  const submit = () => {
    if (!targetProjectId) {
      message.warning('请选择目标项目');
      return;
    }
    if (mode === 'move') {
      modal.confirm({
        title: `确认移动 ${caseIds.length} 条用例？`,
        content: '移动后源项目将不再保留这些用例，执行历史会随用例一并迁移。',
        okText: '确认移动',
        cancelText: '取消',
        onOk: transfer,
      });
      return;
    }
    void transfer();
  };

  return (
    <Modal
      title={mode === 'copy' ? '复制用例到其他项目' : '移动用例到其他项目'}
      open={open}
      onCancel={onClose}
      destroyOnHidden
      footer={<Space><Button onClick={onClose}>取消</Button><Button type="primary" loading={saving} onClick={submit}>{mode === 'copy' ? '开始复制' : '确认移动'}</Button></Space>}
    >
      <Form layout="vertical">
        <Form.Item label="操作方式">
          <Select value={mode} onChange={setMode} options={[{ value: 'copy', label: '复制：保留源项目用例' }, { value: 'move', label: '移动：从源项目移除用例' }]} />
        </Form.Item>
        <Form.Item label="目标项目" required>
          <Select showSearch optionFilterProp="label" value={targetProjectId} onChange={setTargetProjectId} placeholder="选择目标项目" options={targetProjects.map((project) => ({ value: project.id, label: `${project.name} · ${project.code}` }))} />
        </Form.Item>
        <Form.Item label="目标模块" extra="未选择时，用例将保留为未分类">
          <Select allowClear showSearch optionFilterProp="label" value={targetModuleId} onChange={setTargetModuleId} placeholder="选择目标模块" options={modules.map((module) => ({ value: module.id, label: module.name }))} disabled={!targetProjectId} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
