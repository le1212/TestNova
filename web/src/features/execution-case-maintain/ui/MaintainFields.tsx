/**
 * 执行用例维护的表单与展示区块：纯展示组件，状态与副作用留在 CaseMaintainModal。
 * 拆出后主弹窗只负责取数、保存与组合，各区块 props 显式传入。
 */
import { Alert, Button, Checkbox, Input, Popconfirm, Spin } from 'antd';
import { ThunderboltOutlined } from '@ant-design/icons';
import type { AiResult, AiTriage, MaintenanceStatus } from '../api/maintainClient';

export interface MaintainFormState {
  title: string;
  precondition: string;
  stepsText: string;
  expected: string;
}

const AI_TRIAGE_COPY: Record<Exclude<AiTriage, 'change_case'>, { type: 'error' | 'info'; title: string; fallback: string }> = {
  suspected_defect: {
    type: 'error',
    title: '这更像产品缺陷，未生成改写',
    fallback: '建议先创建或关联缺陷；不要把缺陷行为写成预期结果。',
  },
  insufficient_input: {
    type: 'info',
    title: '这句话还不足以判断怎么改',
    fallback: '请补充具体规则，例如数值范围、必填性、提示文案，或明确要改哪个字段。',
  },
  no_change: {
    type: 'info',
    title: '用例已符合这句话，无需修改',
    fallback: '如果仍要调整，可以补充更具体的要求。',
  },
};

function renderValue(value: string | string[]): string {
  return Array.isArray(value)
    ? value.map((step, index) => `${index + 1}. ${step}`).join('\n')
    : String(value || '（空）');
}

type AiMaintainSectionProps = {
  instruction: string;
  loading: boolean;
  saving: boolean;
  hasResult: boolean;
  requirementLabel: string;
  error: string;
  result: AiResult | null;
  executedInRound: boolean;
  syncSnapshot: boolean;
  onInstructionChange: (value: string) => void;
  onGenerate: () => void;
  onApply: () => void;
  onApplyAndSave: () => void;
  onCreateDefect: () => void;
};

/** AI 一键维护整段：输入说明、生成建议、展示 diff 与三分类结论。 */
export function AiMaintainSection({
  instruction,
  loading,
  saving,
  hasResult,
  requirementLabel,
  error,
  result,
  executedInRound,
  syncSnapshot,
  onInstructionChange,
  onGenerate,
  onApply,
  onApplyAndSave,
  onCreateDefect,
}: AiMaintainSectionProps) {
  const triageCopy = result && result.triage !== 'change_case' ? AI_TRIAGE_COPY[result.triage] : null;
  return (
    <section className="exec-maintain-ai">
      <div className="exec-maintain-ai-head">
        <strong>AI 一键维护</strong>
      </div>
      <Input.TextArea
        value={instruction}
        autoSize={{ minRows: 1, maxRows: 3 }}
        maxLength={2000}
        disabled={saving}
        placeholder="例如：实际只支持正整数，预期写错了，标题也一起改"
        onChange={(event) => onInstructionChange(event.target.value)}
      />
      <div className="exec-maintain-ai-actions">
        <span className="exec-maintain-ai-context">
          {requirementLabel}{' · AI 以当前表单内容为基准'}
        </span>
        <Button
          size="small"
          type="primary"
          icon={<ThunderboltOutlined />}
          loading={loading}
          disabled={!instruction.trim() || saving}
          onClick={onGenerate}
        >
          {hasResult ? '重新生成' : '生成修改'}
        </Button>
      </div>
      {error && <Alert type="error" showIcon message={error} />}
      {!!result?.warnings.length && (
        <Alert
          type="warning"
          showIcon
          message="上下文提示"
          description={(
            <ul className="exec-maintain-ai-list">
              {result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
            </ul>
          )}
        />
      )}
      {result?.triage === 'change_case' && result.changes.length > 0 && (
        <div className="exec-maintain-ai-result">
          <div className="exec-maintain-ai-result-title">建议修改</div>
          {result.changes.map((change) => (
            <div className="exec-maintain-ai-change" key={change.field}>
              <div className="exec-maintain-ai-change-head">{change.label}</div>
              <div className="exec-maintain-ai-change-body">
                <div>
                  <span className="exec-maintain-ai-value-label">当前</span>
                  <div className="exec-maintain-ai-value is-old">{renderValue(change.old)}</div>
                </div>
                <div>
                  <span className="exec-maintain-ai-value-label">建议</span>
                  <div className="exec-maintain-ai-value is-new">{renderValue(change.new)}</div>
                </div>
              </div>
              {change.reason && <div className="exec-maintain-ai-reason">理由：{change.reason}</div>}
            </div>
          ))}
          {!!result.placeholders.length && (
            <Alert
              type="warning"
              showIcon
              message="建议值含占位数据，应用前请改成真实值"
              description={result.placeholders.map((item) => `${item.label}：${item.samples.join('、')}`).join('；')}
            />
          )}
          {!!result.dropped.length && (
            <div className="exec-maintain-ai-dropped">模型额外返回了 {result.dropped.join('、')}，已忽略。</div>
          )}
          {!!result.notes.length && (
            <ul className="exec-maintain-ai-list">
              {result.notes.map((note, index) => <li key={index}>{note}</li>)}
            </ul>
          )}
          <div className="exec-maintain-ai-apply">
            <span className="exec-maintain-ai-hint">应用到表单后可先检查；应用并保存会按当前同步选项直接落库。</span>
            <div className="exec-maintain-ai-apply-actions">
              <Button size="small" type="primary" disabled={saving} onClick={onApply}>应用到表单</Button>
              <Popconfirm
                title="应用并保存？"
                description={executedInRound ? '本轮已有执行记录，将只更新用例库。' : syncSnapshot ? '将同时更新本轮未执行实例的快照。' : '只更新用例库，本轮快照保持不变。'}
                okText="保存"
                cancelText="取消"
                disabled={saving}
                onConfirm={onApplyAndSave}
              >
                <Button size="small" disabled={saving}>应用并保存</Button>
              </Popconfirm>
            </div>
          </div>
        </div>
      )}
      {triageCopy && (
        <Alert
          type={triageCopy.type}
          showIcon
          message={triageCopy.title}
          action={result?.triage === 'suspected_defect' ? (
            <Button size="small" danger onClick={onCreateDefect}>创建缺陷</Button>
          ) : undefined}
          description={(
            <ul className="exec-maintain-ai-list">
              {(result?.notes.length ? result.notes : [triageCopy.fallback]).map((note, index) => (
                <li key={index}>{note}</li>
              ))}
            </ul>
          )}
        />
      )}
    </section>
  );
}

type MaintenanceUndoBarProps = {
  status: MaintenanceStatus | null;
  undoing: boolean;
  onUndo: () => void;
};

/** 上次维护摘要与撤销入口；不可撤销时展示冲突原因。 */
export function MaintenanceUndoBar({ status, undoing, onUndo }: MaintenanceUndoBarProps) {
  if (!status?.last) return null;
  return (
    <div className="exec-maintain-undo">
      <span className="exec-maintain-undo-meta">
        上次维护：{status.last.user_name || '—'} · {status.last.created_at} · {status.last.snapshot_synced ? '已同步本轮快照' : '仅更新用例库'}
      </span>
      <div className="exec-maintain-undo-actions">
        <Popconfirm
          title="撤销上次维护？"
          description="将恢复维护前的用例内容；如上次同步了快照，也会恢复本轮快照。"
          okText="撤销"
          cancelText="取消"
          disabled={!status.can_undo || undoing}
          onConfirm={onUndo}
        >
          <Button size="small" danger loading={undoing} disabled={!status.can_undo || undoing}>
            撤销上次维护
          </Button>
        </Popconfirm>
        {!status.can_undo && status.conflict && (
          <span className="exec-maintain-undo-conflict">{status.conflict}</span>
        )}
      </div>
    </div>
  );
}

type LiveDiffAlertProps = {
  liveDiffers: boolean;
  loadingLive: boolean;
  onLoadLatest: () => void;
};

/** 用例库与轮次快照不一致提示：允许一键载入用例库最新内容。 */
export function LiveDiffAlert({ liveDiffers, loadingLive, onLoadLatest }: LiveDiffAlertProps) {
  return (
    <>
      {liveDiffers && (
        <Alert
          type="warning"
          showIcon
          message="用例库内容与当前轮次快照不一致"
          description="当前表单预填的是轮次快照。直接保存会以表单内容同时覆盖用例库和本轮快照；如要基于最新用例库内容维护，请先载入最新内容。"
          action={(
            <Button size="small" onClick={onLoadLatest}>
              载入最新内容
            </Button>
          )}
        />
      )}
      {loadingLive && <div className="exec-maintain-loading"><Spin size="small" /> 正在核对用例库最新内容…</div>}
    </>
  );
}

type MaintainFormFieldsProps = {
  form: MaintainFormState;
  disabled: boolean;
  executedInRound: boolean;
  syncSnapshot: boolean;
  onPatch: (_next: Partial<MaintainFormState>) => void;
  onSyncSnapshotChange: (checked: boolean) => void;
};

/** 用例内容表单与「同步本轮快照」选项。 */
export function MaintainFormFields({
  form,
  disabled,
  executedInRound,
  syncSnapshot,
  onPatch,
  onSyncSnapshotChange,
}: MaintainFormFieldsProps) {
  return (
    <>
      <label className="exec-maintain-field">
        <span>用例标题</span>
        <Input
          value={form.title}
          maxLength={500}
          disabled={disabled}
          onChange={(event) => onPatch({ title: event.target.value })}
          placeholder="如：手机号验证码登录失败"
        />
      </label>
      <label className="exec-maintain-field">
        <span>前置条件</span>
        <Input.TextArea
          value={form.precondition}
          autoSize={{ minRows: 3, maxRows: 8 }}
          disabled={disabled}
          onChange={(event) => onPatch({ precondition: event.target.value })}
          placeholder="执行前需要满足的条件"
        />
      </label>
      <label className="exec-maintain-field">
        <span>测试步骤</span>
        <Input.TextArea
          value={form.stepsText}
          autoSize={{ minRows: 4, maxRows: 12 }}
          disabled={disabled}
          onChange={(event) => onPatch({ stepsText: event.target.value })}
          placeholder="每行一个步骤，行首序号会自动去掉"
        />
      </label>
      <label className="exec-maintain-field">
        <span>预期结果</span>
        <Input.TextArea
          value={form.expected}
          autoSize={{ minRows: 3, maxRows: 8 }}
          disabled={disabled}
          onChange={(event) => onPatch({ expected: event.target.value })}
          placeholder="可观察、可判定的预期结果"
        />
      </label>

      <div className="exec-maintain-sync">
        <Checkbox
          checked={!executedInRound && syncSnapshot}
          disabled={executedInRound || disabled}
          onChange={(event) => onSyncSnapshotChange(event.target.checked)}
        >
          同时更新本轮未执行实例的快照（当前轮次立即生效）
        </Checkbox>
        <span className="exec-maintain-sync-hint">
          {executedInRound
            ? '本轮已有执行记录，不能修改轮次快照。'
            : '取消勾选则只更新用例库，当前轮次继续按原快照执行。'}
        </span>
      </div>
    </>
  );
}
