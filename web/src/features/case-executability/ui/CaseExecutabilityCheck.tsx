/** 用例详情的可执行性检查面板：AI 评审产出带置信度的建议；每条建议行尾提供逐条改进入口，人工确认后才写回。 */
import { useState } from 'react';
import { App as AntApp, Button, Popconfirm, Tooltip } from 'antd';
import { FileDoneOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { DecisionFindings, useDecisionCheck } from '../../ai';
import { CaseImproveModal, runCaseImproveDraft, type CaseImproveCurrent, type CaseImproveDraft } from '../../case-improve';

export default function CaseExecutabilityCheck({
  caseId,
  current,
  canEdit,
  onApplied,
}: {
  caseId: number;
  current: CaseImproveCurrent;
  /** 与用例编辑同口径：非负责人/管理员不展示改进入口（服务端仍按 case.write 强校验） */
  canEdit: boolean;
  onApplied: () => void;
}) {
  const { message } = AntApp.useApp();
  const { data, loading, running, run, refresh } = useDecisionCheck(`/cases/${caseId}/executability-check`, '可执行性检查失败，请稍后重试');
  const [draftGenerating, setDraftGenerating] = useState(false);
  const [draft, setDraft] = useState<CaseImproveDraft | null>(null);

  const available = data?.available ?? false;
  const checkButton = (
    <Tooltip title={available ? undefined : 'AI 评审未配置，请管理员在「系统设置 → AI 配置」中填写对话模型配置'}>
      <Popconfirm title="将把用例内容发送给 AI 进行评审并消耗一次模型调用" okText="开始检查" cancelText="取消" disabled={!available} onConfirm={() => void run()}>
        <Button size="small" icon={<ThunderboltOutlined />} disabled={!available} loading={running}>
          {data?.run ? '重新检查' : '开始检查'}
        </Button>
      </Popconfirm>
    </Tooltip>
  );

  const generateDraft = async (codes: string[]) => {
    setDraftGenerating(true);
    setDraft(null);
    try {
      const response = await runCaseImproveDraft(caseId, codes);
      setDraft(response.data.data);
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setDraftGenerating(false);
    }
  };

  const rowImproveAction = (finding: { code: string; level: string; original_level?: string | null }) => {
    // 低置信度降级只影响「能否当结论」，不改变结论本身的取向：原本判为通过的行不该出现改进入口
    if (!canEdit || finding.level === 'pass' || finding.original_level === 'pass') return null;
    return (
      <Tooltip title="由生成式 AI 按该条结论起草改进稿，需人工确认后才写回用例">
        <Popconfirm
          title="将把用例内容与该条检查结论发送至生成式 AI 服务起草改进稿"
          okText="生成改进稿"
          cancelText="取消"
          onConfirm={() => void generateDraft([finding.code])}
        >
          <Button size="small" icon={<FileDoneOutlined />}>改进</Button>
        </Popconfirm>
      </Tooltip>
    );
  };

  return (
    <section className="case-detail-panel case-detail-executability" aria-label="可执行性检查">
      <div className="case-detail-panel-header">
        <div className="case-detail-section-title"><strong>可执行性检查</strong><span>AI 评审建议 · 只读</span></div>
        {checkButton}
      </div>
      {loading || running ? (
        <div className="case-detail-empty-copy"><GrokBall emotion={GROK_EMOTION.thinking} size={20} lite label={running ? '检查中' : '加载中'} /></div>
      ) : data?.run ? (
        <>
          <DecisionFindings findings={data.run.findings} staleReason={data.stale_reason} rowAction={rowImproveAction} />
          <div className="case-check-footer">
            <span className="muted">
              {data.run.creator_name ? `${data.run.creator_name} · ` : ''}检查于 {data.run.created_at}
            </span>
          </div>
        </>
      ) : (
        <div className="case-detail-empty-copy">
          用AI 评审评估步骤可执行性、预期可判定性、前置充分性与边界覆盖；结果仅供参考，不修改用例。
        </div>
      )}
      <CaseImproveModal
        key={draft?.id ?? 'improve-empty'}
        caseId={caseId}
        current={current}
        draft={draft}
        generating={draftGenerating}
        onClose={() => setDraft(null)}
        onApplied={() => {
          setDraft(null);
          refresh();
          onApplied();
        }}
      />
    </section>
  );
}
