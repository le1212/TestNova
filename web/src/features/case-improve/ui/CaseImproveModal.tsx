/**
 * AI 改进稿预览弹窗：支持两种诊断来源——可执行性检查结论、执行记录备注。
 * 原值与建议值逐字段对比，人工勾选确认后才写回；本组件只做预览与提交，不触发生成。
 *
 * 执行证据来源额外展示：分类结论（改用例 / 疑似缺陷 / 证据不足）、判断依据、证据原文与版本一致性。
 */
import { useMemo, useState } from 'react';
import { Alert, App as AntApp, Button, Checkbox, Empty, Modal, Space, Spin, Tag } from 'antd';
import { applyCaseImprovement } from '../api/improveClient';

export type CaseImproveTriage = 'use_case_fix' | 'suspected_defect' | 'insufficient_evidence';

export interface CaseImproveEvidence {
  record_id: number;
  selected?: boolean;
  result: string;
  executed_at: string;
  executor?: string;
  round_name?: string | null;
  version_name?: string | null;
  endpoint_name?: string | null;
  note: string;
  /** 该记录执行时的用例快照是否与当前一致；null = 没有快照 */
  snapshot_matches_current?: boolean | null;
}

export interface CaseImproveFinding {
  record_id: number;
  issue: string;
  field?: string | null;
  evidence?: string;
}

export interface CaseImproveDraft {
  id: number | null;
  decision_run_id?: number | null;
  draft: { precondition: string; steps: string[]; expected: string; notes: string[] };
  /** 模型越界改写的字段：已按本次结论范围忽略，界面需如实说明而不是静默丢弃 */
  dropped?: string[];
  /** 检出的占位数据（如「账号A」）：应用前必须人工改成真实值，否则复检仍会判含糊 */
  placeholders?: Array<{ field: FieldKey; label: string; samples: string[] }>;
  model: string;
  created_at: string | null;
  source?: 'executability_check' | 'execution_evidence';
  triage?: CaseImproveTriage;
  findings?: CaseImproveFinding[];
  rationale?: Partial<Record<FieldKey, string>>;
  evidence?: CaseImproveEvidence[];
  warnings?: string[];
}

export interface CaseImproveCurrent {
  precondition: string;
  steps: string[];
  expected: string;
}

type FieldKey = 'precondition' | 'steps' | 'expected';

const FIELD_LABELS: Record<FieldKey, string> = {
  precondition: '前置条件',
  steps: '测试步骤',
  expected: '预期结果',
};

const FIELD_ORDER: FieldKey[] = ['precondition', 'steps', 'expected'];

const RESULT_LABELS: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  blocked: '阻塞',
  skipped: '跳过',
};

const TRIAGE_COPY: Record<Exclude<CaseImproveTriage, 'use_case_fix'>, { type: 'error' | 'info'; title: string; description: string }> = {
  suspected_defect: {
    type: 'error',
    title: '疑似产品缺陷，未生成改写',
    description: '备注描述的是产品行为异常，不是用例写法问题。请优先创建或关联缺陷；把缺陷行为写成预期结果会让用例失去检出能力。',
  },
  insufficient_evidence: {
    type: 'info',
    title: '证据不足，未生成改写',
    description: '该备注不足以判断用例是否需要修改。如果确有偏差，请补充更明确的实际表现后再试。',
  },
};

/** 弹窗内展示的候选字段：仅改进稿实际给出内容的字段 */
function candidateFields(draft: CaseImproveDraft['draft']): Array<{ key: FieldKey; value: string[] }> {
  const values: Record<FieldKey, string[]> = {
    precondition: draft.precondition ? [draft.precondition] : [],
    steps: draft.steps,
    expected: draft.expected ? [draft.expected] : [],
  };
  return FIELD_ORDER.filter((key) => values[key].length > 0).map((key) => ({ key, value: values[key] }));
}

export default function CaseImproveModal({
  caseId,
  current,
  draft,
  generating,
  title,
  onClose,
  onApplied,
}: {
  caseId: number;
  current: CaseImproveCurrent;
  draft: CaseImproveDraft | null;
  generating: boolean;
  /** 弹窗标题；执行证据来源传「基于执行记录的改进稿」，缺省沿用「AI 改进稿」 */
  title?: string;
  onClose: () => void;
  onApplied: () => void;
}) {
  const { message } = AntApp.useApp();
  // 勾选状态随草稿初始化（父组件以 draft.id 作为 key 重挂载本组件），新草稿默认全选
  const [selected, setSelected] = useState<Record<FieldKey, boolean>>(() =>
    Object.fromEntries(candidateFields(draft?.draft ?? { precondition: '', steps: [], expected: '', notes: [] }).map(({ key }) => [key, true])) as Record<FieldKey, boolean>
  );
  const [applying, setApplying] = useState(false);
  const fields = useMemo(() => (draft ? candidateFields(draft.draft) : []), [draft]);

  const checkedCount = fields.filter(({ key }) => selected[key]).length;
  const triage = draft?.triage;
  const actionable = Boolean(
    draft?.id
    && fields.length > 0
    && triage !== 'suspected_defect'
    && triage !== 'insufficient_evidence'
  );
  const triageCopy = triage && triage !== 'use_case_fix' ? TRIAGE_COPY[triage] : null;
  // 通过态仍可能暴露用例文字错误：让用户看到「为什么通过还要改」
  const passedMismatch = triage === 'use_case_fix' && draft?.evidence?.some((item) => item.selected && item.result === 'passed');
  const droppedLabels = (draft?.dropped || []).map((key) => FIELD_LABELS[key as FieldKey] || key);
  const droppedMessage = !draft || !droppedLabels.length
    ? ''
    : draft.source === 'execution_evidence' && !actionable
      ? `模型额外返回了${droppedLabels.join('、')}，已按本次结论忽略。`
      : `模型额外改写了${droppedLabels.join('、')}，已按本次结论范围忽略${draft.source === 'execution_evidence' ? '' : '；需要时可分别点各条结论的「改进」'}。`;

  const apply = async () => {
    if (!draft?.id) return;
    const fieldsPayload: Record<string, string | string[]> = {};
    for (const { key, value } of fields) {
      if (selected[key]) fieldsPayload[key] = key === 'steps' ? value : value[0];
    }
    setApplying(true);
    try {
      const { data } = await applyCaseImprovement(caseId, {
        suggestion_id: draft.id,
        fields: fieldsPayload,
      });
      message.success(`已应用 ${data.changes.length} 项改进`);
      onApplied();
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setApplying(false);
    }
  };

  const originalText = (key: FieldKey): string => {
    if (key === 'steps') return current.steps.map((step, index) => `${index + 1}. ${step}`).join('\n');
    return key === 'precondition' ? current.precondition : current.expected;
  };
  const draftText = (key: FieldKey, value: string[]): string => (key === 'steps' ? value.map((step, index) => `${index + 1}. ${step}`).join('\n') : value[0] || '');

  const footer = generating || !draft
    ? null
    : actionable
      ? (
        <Space>
          <Button disabled={applying} onClick={onClose}>取消</Button>
          <Button type="primary" loading={applying} disabled={checkedCount === 0} onClick={() => void apply()}>
            应用所选字段（{checkedCount}）
          </Button>
        </Space>
      )
      : <Button onClick={onClose}>关闭</Button>;

  return (
    <Modal
      title={title || 'AI 改进稿'}
      open={generating || Boolean(draft)}
      onCancel={() => { if (!applying) onClose(); }}
      width={760}
      maskClosable={!applying}
      footer={footer}
    >
      {generating ? (
        <div style={{ textAlign: 'center', padding: '32px 0' }}>
          <Spin />
          <div className="muted" style={{ marginTop: 12 }}>正在按执行记录起草改进稿…</div>
        </div>
      ) : draft ? (
        <div>
          {triageCopy && (
            <Alert
              type={triageCopy.type}
              showIcon
              style={{ marginBottom: 8 }}
              message={triageCopy.title}
              description={triageCopy.description}
            />
          )}
          {passedMismatch && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 8 }}
              message="本次执行结果为通过，但用例文字与实际行为不一致"
              description="改写以备注中的实际行为为准：通过只代表本次执行被接受，不代表原用例的描述准确。"
            />
          )}
          {!!draft.warnings?.length && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 8 }}
              message="证据提示"
              description={(
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {draft.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
                </ul>
              )}
            />
          )}
          {!!draft.findings?.length && (
            <div className="case-improve-findings">
              <div className="case-improve-findings-title">判断依据</div>
              <ul>
                {draft.findings.map((finding, index) => (
                  <li key={`${finding.record_id}-${index}`}>
                    <Tag>{finding.field && finding.field !== 'none' ? FIELD_LABELS[finding.field as FieldKey] || finding.field : '整体'}</Tag>
                    <span>{finding.issue}</span>
                    {finding.evidence && (
                      <span className="muted">（执行记录 #{finding.record_id}：{finding.evidence}）</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!!draft.evidence?.length && (
            <details className="case-improve-evidence" open={!actionable}>
              <summary>执行证据（{draft.evidence.length} 条）</summary>
              {draft.evidence.map((item) => (
                <article className="case-improve-evidence-item" key={item.record_id}>
                  <div className="case-improve-evidence-meta">
                    <strong>执行记录 #{item.record_id}</strong>
                    <span>{RESULT_LABELS[item.result] || item.result} · {item.executed_at}</span>
                    {item.endpoint_name && <span>{item.endpoint_name}</span>}
                    {item.snapshot_matches_current === false && <Tag color="warning">用例已变更</Tag>}
                  </div>
                  <div className="case-improve-evidence-note">{item.note}</div>
                </article>
              ))}
            </details>
          )}
          {!!draft.draft.notes.length && (
            <ul className="case-improve-notes">
              {draft.draft.notes.map((note, index) => <li key={index}>{note}</li>)}
            </ul>
          )}
          <div className="case-improve-meta">
            <Tag>{draft.model}</Tag>
            <span className="muted">
              {draft.source === 'execution_evidence'
                ? '勾选需要应用的字段，未选字段保持原值；执行记录本身不会被修改。'
                : '勾选需要应用的字段，未选字段保持原值；应用后可执行性检查结果将标记为过期。'}
            </span>
          </div>
          {droppedMessage && (
            <div className="muted" style={{ marginBottom: 8, fontSize: 13 }}>{droppedMessage}</div>
          )}
          {!!draft.placeholders?.length && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 8 }}
              message="改进稿含占位数据，应用前请改成真实值"
              description={(
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {draft.placeholders.map((item, index) => (
                    <li key={index}>
                      {FIELD_LABELS[item.field]}：{item.samples.join('、')}（{item.label}）
                    </li>
                  ))}
                </ul>
              )}
            />
          )}
          {fields.length ? (
            <div className="case-improve-fields">
              {fields.map(({ key, value }) => (
                <div className="case-improve-field" key={key}>
                  <div className="case-improve-field-head">
                    <Checkbox
                      checked={selected[key]}
                      onChange={(event) => setSelected((prev) => ({ ...prev, [key]: event.target.checked }))}
                    >
                      <strong>{FIELD_LABELS[key]}</strong>
                    </Checkbox>
                  </div>
                  <div className="case-improve-values">
                    <div className="case-improve-value-block">
                      <span className="case-improve-value-label">当前值</span>
                      <div className="case-improve-original">{originalText(key) || '（空）'}</div>
                    </div>
                    <div className="case-improve-value-block">
                      <span className="case-improve-value-label">建议值</span>
                      <div className="case-improve-draft">{draftText(key, value)}</div>
                      {draft.rationale?.[key] && <div className="case-improve-rationale">理由：{draft.rationale[key]}</div>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : !triageCopy ? (
            <Empty description="改进稿为空" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          ) : null}
        </div>
      ) : (
        <Empty description="改进稿为空" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      )}
    </Modal>
  );
}
