/**
 * 执行期间维护用例内容：预填当前轮次快照，保存时可选同步本轮未执行实例。
 * 本轮已有执行记录时只允许更新用例库，避免追溯改写已执行实例的测试基线。
 *
 * AI 一键维护：用户输入一句话，AI 判断标题/前置/步骤/预期要改什么；
 * AI 只把结果填进表单，最终保存仍走人工确认与轮次快照同步逻辑。
 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, App as AntApp, Button, Modal } from 'antd';
import { errorText } from '../../../shared/lib/errorText';
import {
  fetchCaseDetail,
  fetchMaintenanceStatus,
  generateMaintainDraft,
  saveCaseContent,
  undoMaintenance,
  type AiResult,
  type CaseRow,
  type MaintainedPayload,
  type MaintenanceStatus,
  type UndonePayload,
} from '../api/maintainClient';
import { CaseDefectModal } from './CaseDefectModal';
import {
  AiMaintainSection,
  LiveDiffAlert,
  MaintainFormFields,
  MaintenanceUndoBar,
  type MaintainFormState,
} from './MaintainFields';

interface Props {
  open: boolean;
  roundId: number;
  caseItem: CaseRow | null;
  /** 当前端实例最近一次执行记录，用于缺陷关联；没有则为 null */
  recordId?: number | null;
  /** 本轮该用例是否已有执行结果/记录：有则只能更新用例库 */
  executedInRound: boolean;
  onClose: () => void;
  onSaved: (payload: MaintainedPayload) => void;
  onUndone: (payload: UndonePayload) => void;
}

function normalizeSteps(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((step) => String(step ?? '').trim()).filter(Boolean);
  return String(value ?? '')
    .split(/\r?\n/)
    .map((step) => step.trim())
    .filter(Boolean);
}

function formFrom(row: Partial<CaseRow> | null): MaintainFormState {
  return {
    title: String(row?.title || ''),
    precondition: String(row?.precondition || ''),
    stepsText: normalizeSteps(row?.steps).join('\n'),
    expected: String(row?.expected || ''),
  };
}

function contentSignature(row: CaseRow | null): string {
  return JSON.stringify({
    title: String(row?.title || '').trim(),
    precondition: String(row?.precondition || '').trim(),
    steps: normalizeSteps(row?.steps),
    expected: String(row?.expected || '').trim(),
  });
}

export function CaseMaintainModal({
  open,
  roundId,
  caseItem,
  recordId,
  executedInRound,
  onClose,
  onSaved,
  onUndone,
}: Props) {
  const { message } = AntApp.useApp();
  const [form, setForm] = useState<MaintainFormState>(() => formFrom(caseItem));
  const [liveCase, setLiveCase] = useState<CaseRow | null>(null);
  const [loadingLive, setLoadingLive] = useState(false);
  const [syncSnapshot, setSyncSnapshot] = useState(!executedInRound);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [aiInstruction, setAiInstruction] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiResult | null>(null);
  const [aiSuggestionId, setAiSuggestionId] = useState<number | null>(null);
  const [aiError, setAiError] = useState('');
  const [maintenanceStatus, setMaintenanceStatus] = useState<MaintenanceStatus | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [defectOpen, setDefectOpen] = useState(false);

  useEffect(() => {
    if (!open || !caseItem) return;
    setForm(formFrom(caseItem));
    setLiveCase(null);
    setError('');
    setSyncSnapshot(!executedInRound);
    setAiInstruction('');
    setAiLoading(false);
    setAiResult(null);
    setAiSuggestionId(null);
    setAiError('');
    setMaintenanceStatus(null);
    setUndoing(false);
    setDefectOpen(false);
    let cancelled = false;
    setLoadingLive(true);
    fetchCaseDetail(caseItem.id)
      .then((data) => { if (!cancelled) setLiveCase(data); })
      .catch(() => { if (!cancelled) setLiveCase(null); })
      .finally(() => { if (!cancelled) setLoadingLive(false); });
    fetchMaintenanceStatus(roundId, caseItem.id)
      .then((data) => { if (!cancelled) setMaintenanceStatus(data); })
      .catch(() => { if (!cancelled) setMaintenanceStatus(null); });
    return () => { cancelled = true; };
  }, [open, caseItem?.id, roundId, executedInRound]);

  const liveDiffers = useMemo(
    () => Boolean(liveCase && caseItem && contentSignature(liveCase) !== contentSignature(caseItem)),
    [liveCase, caseItem]
  );

  if (!caseItem) return null;

  const patch = (next: Partial<MaintainFormState>) => { setForm((prev) => ({ ...prev, ...next })); setError(''); };

  const generateAi = async () => {
    const instruction = aiInstruction.trim();
    if (!instruction) {
      setAiError('请先输入一句维护说明');
      return;
    }
    setAiLoading(true);
    setAiError('');
    setAiResult(null);
    try {
      const steps = form.stepsText.split(/\r?\n/).map((step) => step.trim()).filter(Boolean);
      const data = await generateMaintainDraft(roundId, caseItem.id, {
        instruction,
        base: {
          title: form.title,
          precondition: form.precondition,
          steps,
          expected: form.expected,
        },
      });
      setAiResult(data);
    } catch (requestError: any) {
      setAiError(errorText(requestError, 'AI 生成失败，请稍后重试'));
    } finally {
      setAiLoading(false);
    }
  };

  const formWithAi = (base: MaintainFormState, result: AiResult): MaintainFormState => {
    const next = { ...base };
    for (const change of result.changes) {
      if (change.field === 'steps') next.stepsText = (change.new as string[]).join('\n');
      else next[change.field] = String(change.new);
    }
    return next;
  };

  const applyAi = () => {
    if (!aiResult || aiResult.triage !== 'change_case' || !aiResult.changes.length) return;
    setForm(formWithAi(form, aiResult));
    setAiSuggestionId(aiResult.id);
    setError('');
    message.success('AI 建议已填入表单，请确认后保存');
  };

  const save = async (overrideForm?: MaintainFormState, overrideSuggestionId?: number | null) => {
    const source = overrideForm ?? form;
    const title = source.title.trim();
    if (!title) {
      setError('用例标题不能为空');
      return;
    }
    const steps = source.stepsText.split(/\r?\n/).map((step) => step.trim()).filter(Boolean);
    const suggestionId = overrideSuggestionId !== undefined ? overrideSuggestionId : aiSuggestionId;
    setSaving(true);
    setError('');
    try {
      const data = await saveCaseContent(roundId, caseItem.id, {
        title,
        precondition: source.precondition,
        steps,
        expected: source.expected,
        sync_round_snapshot: executedInRound ? false : syncSnapshot,
        expected_updated_at: liveCase?.updated_at || caseItem.updated_at || undefined,
        suggestion_id: suggestionId || undefined,
      });
      onSaved({
        title,
        precondition: source.precondition,
        steps,
        expected: source.expected,
        updated_at: String(data.updated_at || ''),
        snapshot_synced: Boolean(data.snapshot_synced),
      });
    } catch (requestError: any) {
      setError(errorText(requestError, '保存失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  const applyAndSave = () => {
    if (!aiResult || aiResult.triage !== 'change_case' || !aiResult.changes.length) return;
    const next = formWithAi(form, aiResult);
    setForm(next);
    setAiSuggestionId(aiResult.id);
    void save(next, aiResult.id);
  };

  const undo = async () => {
    setUndoing(true);
    setError('');
    try {
      const data = await undoMaintenance(roundId, caseItem.id);
      const restored = data?.restored || {};
      setForm(formFrom(restored));
      setAiResult(null);
      setAiSuggestionId(null);
      setMaintenanceStatus({ can_undo: false, last: null, conflict: null });
      onUndone({
        title: String(restored.title || ''),
        precondition: String(restored.precondition || ''),
        steps: Array.isArray(restored.steps) ? restored.steps : [],
        expected: String(restored.expected || ''),
        updated_at: String(data?.updated_at || ''),
        snapshot_restored: Boolean(data?.snapshot_restored),
      });
      message.success('已撤销上次维护');
    } catch (requestError: any) {
      setError(errorText(requestError, '撤销失败，请稍后重试'));
    } finally {
      setUndoing(false);
    }
  };

  const footer = (
    <div className="exec-maintain-footer">
      <Button disabled={saving} onClick={onClose}>取消</Button>
      <Button type="primary" loading={saving} onClick={() => void save()}>保存</Button>
    </div>
  );

  const requirementTitle = liveCase?.requirement?.point_title || aiResult?.requirement?.point_title || '';
  const requirementLabel = loadingLive ? '正在读取需求点…' : (requirementTitle ? `需求点：${requirementTitle}` : '未关联需求点');

  return (
    <Modal
      title="维护用例"
      open={open}
      width={760}
      onCancel={() => { if (!saving) onClose(); }}
      maskClosable={!saving}
      footer={footer}
      destroyOnHidden
    >
      <div className="exec-maintain-body">
        {executedInRound && (
          <Alert
            type="warning"
            showIcon
            message="该用例在本轮已有执行记录"
            description="本轮快照保持不变，避免追溯改写已执行实例的测试基线；本次修改只更新用例库，从下一轮生效。"
          />
        )}

        <AiMaintainSection
          instruction={aiInstruction}
          loading={aiLoading}
          saving={saving}
          hasResult={Boolean(aiResult)}
          requirementLabel={requirementLabel}
          error={aiError}
          result={aiResult}
          executedInRound={executedInRound}
          syncSnapshot={syncSnapshot}
          onInstructionChange={(value) => { setAiInstruction(value); setAiError(''); }}
          onGenerate={() => void generateAi()}
          onApply={applyAi}
          onApplyAndSave={applyAndSave}
          onCreateDefect={() => setDefectOpen(true)}
        />

        <MaintenanceUndoBar status={maintenanceStatus} undoing={undoing} onUndo={() => void undo()} />

        <LiveDiffAlert
          liveDiffers={liveDiffers}
          loadingLive={loadingLive}
          onLoadLatest={() => {
            setForm(formFrom(liveCase));
            setError('');
            setAiResult(null);
            setAiSuggestionId(null);
          }}
        />
        {error && <Alert type="error" showIcon message={error} />}

        <MaintainFormFields
          form={form}
          disabled={saving}
          executedInRound={executedInRound}
          syncSnapshot={syncSnapshot}
          onPatch={patch}
          onSyncSnapshotChange={setSyncSnapshot}
        />

        <CaseDefectModal
          open={defectOpen}
          roundId={roundId}
          caseId={caseItem.id}
          caseTitle={caseItem.title || ''}
          requirementTitle={liveCase?.requirement?.point_title || aiResult?.requirement?.point_title}
          recordId={recordId ?? null}
          instruction={aiInstruction}
          notes={aiResult?.notes || []}
          onClose={() => setDefectOpen(false)}
          onCreated={(defect) => {
            setDefectOpen(false);
            message.success(`已创建缺陷 ${defect.defect_no}`);
          }}
        />
      </div>
    </Modal>
  );
}
