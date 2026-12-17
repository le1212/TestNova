/** 业务场景工作台：AI 提取后的场景草案复核。 */
import { Button, Input, Select, Space } from 'antd';
import { DeleteOutlined } from '@ant-design/icons';
import type { RequirementPoint, ScenarioDraft, ScenarioKind } from '../../../entities/requirement';
import { KIND_OPTIONS } from '../config/scenarioKinds';

export function ScenarioDraftReview(props: {
  drafts: ScenarioDraft[];
  points: RequirementPoint[];
  pointOptions: Array<{ value: number; label: string }>;
  adopting: boolean;
  onDiscard: () => void;
  onAdopt: () => Promise<void> | void;
  onUpdateDraft: (_index: number, _patch: Partial<ScenarioDraft>) => void;
  onSetDraftStep: (_draftIndex: number, _stepIndex: number, _patch: { requirement_point_id?: number | null; label?: string }) => void;
  onRemoveDraft: (_index: number) => void;
}) {
  const { drafts, points, pointOptions, adopting, onDiscard, onAdopt, onUpdateDraft, onSetDraftStep, onRemoveDraft } = props;
  return (
    <div className="scenario-drafts">
      <div className="scenario-detail-toolbar">
        <div>
          <h4>AI 提取的场景草案（{drafts.length}）</h4>
          <span className="scenario-detail-hint">未挂需求点的步骤会以自由步骤保留</span>
        </div>
        <Space>
          <Button size="small" onClick={onDiscard}>放弃</Button>
          <Button size="small" type="primary" loading={adopting} onClick={onAdopt}>采纳全部</Button>
        </Space>
      </div>
      {drafts.map((draft, draftIndex) => (
        <div className="scenario-draft" key={`${draft.name}-${draftIndex}`}>
          <div className="scenario-draft-head">
            <Input
              size="small"
              className="scenario-draft-name"
              value={draft.name}
              onChange={(e) => onUpdateDraft(draftIndex, { name: e.target.value })}
            />
            <Select
              size="small"
              className="scenario-draft-kind"
              value={draft.kind}
              onChange={(kind: ScenarioKind) => onUpdateDraft(draftIndex, { kind })}
              options={KIND_OPTIONS}
            />
            <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="移除草案" onClick={() => onRemoveDraft(draftIndex)} />
          </div>
          {draft.description && <div className="scenario-draft-desc">{draft.description}</div>}
          <div className="scenario-draft-steps">
            {draft.steps.map((step, stepIndex) => (
              <div className="scenario-draft-step" key={stepIndex}>
                <span className="scenario-step-index">{stepIndex + 1}</span>
                <Select
                  size="small"
                  className="scenario-draft-point"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="挂到需求点"
                  value={step.requirement_point_id ?? undefined}
                  onChange={(value) => {
                    const pointId = value ? Number(value) : null;
                    const title = pointId ? points.find((p) => p.id === pointId)?.title || step.label : step.label;
                    onSetDraftStep(draftIndex, stepIndex, { requirement_point_id: pointId, label: title });
                  }}
                  options={pointOptions}
                />
                {!step.requirement_point_id && (
                  <Input
                    size="small"
                    className="scenario-draft-label"
                    placeholder="自由步骤描述"
                    value={step.label}
                    onChange={(e) => onSetDraftStep(draftIndex, stepIndex, { label: e.target.value })}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
