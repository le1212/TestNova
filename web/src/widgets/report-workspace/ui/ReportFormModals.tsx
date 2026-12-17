/** 报告生成 / 新建弹窗：只保留表单与展示，数据与提交逻辑由报告工作区注入。 */
import { Alert, Checkbox, Input, Modal, Select } from 'antd';

export interface ReportOption {
  value: number;
  label: string;
}

export interface ReportRoundOption { id: number; name: string }

interface GenerateProps {
  open: boolean;
  submitting: boolean;
  versionId: number | null;
  roundId: number;
  rounds: ReportRoundOption[];
  ai: boolean;
  existingName: string | null;
  versionOptions: ReportOption[];
  onVersionChange: (_value: number | null) => void;
  onRoundChange: (_value: number) => void;
  onAiChange: (_value: boolean) => void;
  onCancel: () => void;
  onOk: () => void;
}

export function ReportGenerateModal({
  open,
  submitting,
  versionId,
  roundId,
  rounds,
  ai,
  existingName,
  versionOptions,
  onVersionChange,
  onRoundChange,
  onAiChange,
  onCancel,
  onOk,
}: GenerateProps) {
  return (
    <Modal
      title="生成测试报告"
      open={open}
      width={480}
      destroyOnHidden
      confirmLoading={submitting}
      okText="生成报告"
      okButtonProps={{ disabled: !versionId }}
      onCancel={onCancel}
      onOk={onOk}
    >
      <div className="report-form">
        <div className="report-form-label">目标版本</div>
        <Select
          showSearch
          optionFilterProp="label"
          placeholder="选择要生成报告的版本"
          style={{ width: '100%' }}
          value={versionId}
          onChange={onVersionChange}
          options={versionOptions}
        />
        <div className="report-form-label">统计范围</div>
        <Select
          style={{ width: '100%' }}
          value={roundId}
          disabled={!versionId}
          onChange={onRoundChange}
          options={[
            { value: -1, label: '汇总全部轮次' },
            ...rounds.map((r) => ({ value: r.id, label: `仅「${r.name}」` })),
          ]}
        />
        <Checkbox
          checked={ai}
          onChange={(event) => onAiChange(event.target.checked)}
          style={{ marginTop: 8 }}
        >
          AI 智能分析增强
        </Checkbox>
        <div className="muted" style={{ fontSize: 12 }}>
          由 AI 撰写综合评估与结论建议（表格数字仍由系统统计保证准确），生成约需 10-40 秒；关闭后按统计模板即时生成。
        </div>
        {versionId && !rounds.length && (
          <Alert type="info" showIcon message="该版本尚无执行轮次，生成的报告将只包含版本概况与用例集数据。" />
        )}
        {existingName && (
          <Alert type="warning" showIcon message={`该范围已存在报告「${existingName}」，重新生成将更新其内容。`} />
        )}
      </div>
    </Modal>
  );
}

interface CreateProps {
  open: boolean;
  submitting: boolean;
  form: { name: string; summary: string; version_id: number | null; round_id: number | null; content: string };
  versionOptions: ReportOption[];
  rounds: ReportRoundOption[];
  onFormChange: (_patch: Partial<CreateProps['form']>) => void;
  onVersionChange: (_value: number | null) => void;
  onCancel: () => void;
  onOk: () => void;
}

export function ReportCreateModal({
  open,
  submitting,
  form,
  versionOptions,
  rounds,
  onFormChange,
  onVersionChange,
  onCancel,
  onOk,
}: CreateProps) {
  return (
    <Modal
      title="新建报告"
      open={open}
      width={720}
      destroyOnHidden
      confirmLoading={submitting}
      okText="创建"
      onCancel={onCancel}
      onOk={onOk}
    >
      <div className="report-form">
        <div className="report-form-label">报告名称</div>
        <Input
          value={form.name}
          maxLength={120}
          placeholder="如：V2.3 一轮测试报告"
          onChange={(event) => onFormChange({ name: event.target.value })}
        />
        <div className="report-edit-row">
          <Select
            allowClear
            placeholder="关联版本"
            style={{ width: 210 }}
            value={form.version_id}
            onChange={onVersionChange}
            options={versionOptions}
          />
          <Select
            allowClear
            placeholder="关联轮次"
            style={{ width: 200 }}
            value={form.round_id}
            disabled={!form.version_id}
            onChange={(value) => onFormChange({ round_id: value ?? null })}
            options={rounds.map((r) => ({ value: r.id, label: r.name }))}
          />
          <Input
            value={form.summary}
            maxLength={120}
            placeholder="摘要（列表页展示）"
            style={{ flex: 1, minWidth: 200 }}
            onChange={(event) => onFormChange({ summary: event.target.value })}
          />
        </div>
        <div className="report-form-label">报告内容（Markdown）</div>
        <Input.TextArea
          value={form.content}
          autoSize={{ minRows: 12, maxRows: 20 }}
          onChange={(event) => onFormChange({ content: event.target.value })}
        />
      </div>
    </Modal>
  );
}
