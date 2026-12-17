/** 生成用例前的已有用例预检弹窗：E2E 看场景是否已有整链用例，点级看需求点是否已有用例。 */
import { Button, Modal, Tag } from 'antd';
import { CASE_STATUS_MAP } from '../../../entities/case';
import { CasePrecheck, ExistingCaseBrief } from '../../../entities/requirement';

interface CasePrecheckModalProps {
  precheck: CasePrecheck | null;
  onUseExisting: () => void;
  onRegenerate: () => void;
  onCancel: () => void;
}

function ExistingCaseRow({ item }: { item: ExistingCaseBrief }) {
  return (
    <div className="case-precheck-case">
      <span className="case-precheck-case-title" title={item.title}>{item.title}</span>
      <Tag className={`requirements-priority-tag requirements-priority-${(item.priority || 'P2').toLowerCase()}`}>{item.priority || 'P2'}</Tag>
      <span className="case-precheck-case-status">{CASE_STATUS_MAP[item.status || ''] || item.status || '—'}</span>
    </div>
  );
}

export function CasePrecheckModal({ precheck, onUseExisting, onRegenerate, onCancel }: CasePrecheckModalProps) {
  const isE2e = precheck?.mode === 'e2e';
  const e2eCases = precheck?.cases ?? [];
  return (
    <Modal
      title={isE2e ? '该场景已有 E2E 用例' : '相关需求点已有关联用例'}
      open={Boolean(precheck)}
      onCancel={onCancel}
      width={620}
      footer={[
        <Button key="cancel" onClick={onCancel}>取消</Button>,
        <Button key="regenerate" onClick={onRegenerate}>{isE2e ? '仍要生成新 E2E 用例' : '仍要生成'}</Button>,
        <Button key="use" type="primary" onClick={onUseExisting}>使用已有用例</Button>,
      ]}
    >
      <div className="case-precheck">
        <p className="case-precheck-hint">
          {isE2e
            ? `业务场景「${precheck?.scenario?.name || '当前场景'}」已有 ${precheck?.total_cases ?? 0} 条 E2E 用例，场景 E2E 覆盖已生效。可直接使用已有用例，也可以再生成一条新的整链用例。`
            : `以下需求点已有点级专项用例（共 ${precheck?.total_cases ?? 0} 条，E2E 不计入）。可直接使用已有用例，无需重复生成；也可以选择重新生成一批点级用例。`}
        </p>
        {isE2e ? (
          <div className="case-precheck-point">
            <div className="case-precheck-point-head">
              <span className="case-precheck-point-title">已关联的 E2E 用例</span>
              <span className="case-precheck-point-count">{e2eCases.length} 条</span>
            </div>
            <div className="case-precheck-case-list">
              {e2eCases.map((item) => <ExistingCaseRow key={item.id} item={item} />)}
            </div>
          </div>
        ) : (
          (precheck?.points ?? []).map((point) => (
            <div className="case-precheck-point" key={point.requirement_point_id}>
              <div className="case-precheck-point-head">
                <span className="case-precheck-point-title" title={point.point_title}>{point.point_title}</span>
                <span className="case-precheck-point-count">{point.cases.length} 条</span>
              </div>
              <div className="case-precheck-case-list">
                {point.cases.map((item) => <ExistingCaseRow key={item.id} item={item} />)}
              </div>
            </div>
          ))
        )}
      </div>
    </Modal>
  );
}
