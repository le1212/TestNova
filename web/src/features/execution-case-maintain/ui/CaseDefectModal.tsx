/**
 * 执行页疑似缺陷 → 一键建缺陷。
 * 预填 AI 判断依据与用户说明，负责人默认当前账号；关联用例、版本、需求点与当前执行记录。
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, Select } from 'antd';
import { errorText } from '../../../shared/lib/errorText';
import { createCaseDefect, type CreatedDefect } from '../api/maintainClient';

interface Props {
  open: boolean;
  roundId: number;
  caseId: number;
  caseTitle: string;
  requirementTitle?: string;
  recordId?: number | null;
  instruction: string;
  notes: string[];
  onClose: () => void;
  onCreated: (defect: CreatedDefect) => void;
}

const SEVERITY_OPTIONS = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'critical', label: '严重' },
];

const PRIORITY_OPTIONS = ['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }));

function buildDescription(caseTitle: string, requirementTitle: string | undefined, instruction: string, notes: string[]): string {
  const lines = [
    'AI 判断：疑似产品缺陷',
    `用户说明：${instruction}`,
    '判断依据：',
    ...(notes.length ? notes.map((note) => `- ${note}`) : ['- （未提供补充说明）']),
    '',
    `用例：${caseTitle}`,
    `需求点：${requirementTitle || '未关联'}`,
  ];
  return lines.join('\n');
}

export function CaseDefectModal({
  open,
  roundId,
  caseId,
  caseTitle,
  requirementTitle,
  recordId,
  instruction,
  notes,
  onClose,
  onCreated,
}: Props) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState('medium');
  const [priority, setPriority] = useState('P2');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setTitle(`${caseTitle} - 疑似缺陷`.slice(0, 500));
    setDescription(buildDescription(caseTitle, requirementTitle, instruction, notes));
    setSeverity('medium');
    setPriority('P2');
    setError('');
  }, [open, caseId, caseTitle, requirementTitle, instruction, notes]);

  const submit = async () => {
    if (!title.trim()) {
      setError('缺陷标题不能为空');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const defect = await createCaseDefect(roundId, caseId, {
        title: title.trim(),
        description,
        severity,
        priority,
        record_id: recordId || null,
        instruction,
        ai_notes: notes,
      });
      onCreated(defect);
    } catch (requestError: any) {
      setError(errorText(requestError, '创建缺陷失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  const footer = (
    <div className="exec-maintain-footer">
      <Button disabled={saving} onClick={onClose}>取消</Button>
      <Button type="primary" danger loading={saving} onClick={() => void submit()}>创建缺陷</Button>
    </div>
  );

  return (
    <Modal
      title="创建缺陷"
      open={open}
      width={640}
      zIndex={1200}
      onCancel={() => { if (!saving) onClose(); }}
      maskClosable={!saving}
      footer={footer}
      destroyOnHidden
    >
      <div className="exec-maintain-body">
        <Alert
          type="info"
          showIcon
          message={recordId ? `将关联执行记录 #${recordId}` : '当前实例暂无执行记录'}
          description="同时关联用例、当前版本与需求点；负责人默认当前账号，可在缺陷详情中调整。"
        />
        {error && <Alert type="error" showIcon message={error} />}
        <label className="exec-maintain-field">
          <span>缺陷标题</span>
          <Input value={title} maxLength={500} disabled={saving} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className="exec-maintain-field">
          <span>缺陷描述</span>
          <Input.TextArea
            value={description}
            autoSize={{ minRows: 6, maxRows: 12 }}
            disabled={saving}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <div className="exec-maintain-defect-row">
          <label className="exec-maintain-field">
            <span>严重程度</span>
            <Select value={severity} disabled={saving} options={SEVERITY_OPTIONS} onChange={setSeverity} />
          </label>
          <label className="exec-maintain-field">
            <span>优先级</span>
            <Select value={priority} disabled={saving} options={PRIORITY_OPTIONS} onChange={setPriority} />
          </label>
        </div>
      </div>
    </Modal>
  );
}
