/**
 * 执行页 AI 批量维护：对选中的多条用例逐条生成一句话维护建议。
 * 审核队列逐条展示 diff；勾选后按用例保存（本轮未执行则同步快照，已执行只更新用例库）。
 * 单批最多 20 条，避免一次点击产生过多模型调用。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App as AntApp, Button, Checkbox, Empty, Input, Modal, Progress, Spin, Tag } from 'antd';
import { errorText } from '../../../shared/lib/errorText';
import { generateBatchMaintainDraft, saveBatchCaseContent } from '../api/batchClient';
import type { AiChange, AiResult, AiTriage } from '../../execution-case-maintain';

const MAX_BATCH_CASES = 20;

export interface BatchCaseItem {
  id: number;
  key: string;
  title?: string | null;
  precondition?: string | null;
  steps?: string[] | null;
  expected?: string | null;
  updated_at?: string | null;
  author?: string | null;
}

interface BatchRow {
  caseItem: BatchCaseItem;
  result: AiResult | null;
  error: string;
  selected: boolean;
  applyError: string;
  applied: boolean;
}

interface Props {
  open: boolean;
  roundId: number;
  cases: BatchCaseItem[];
  executedCaseIds: number[];
  userName?: string;
  userRole?: string;
  isSystemAdmin?: boolean;
  onClose: () => void;
  onApplied: (_payload: {
    caseId: number;
    title: string;
    precondition: string;
    steps: string[];
    expected: string;
    updated_at: string;
    snapshot_synced: boolean;
  }) => void;
}

const TRIAGE_LABEL: Record<AiTriage, string> = {
  change_case: '改用例',
  suspected_defect: '疑似缺陷',
  insufficient_input: '信息不足',
  no_change: '无需修改',
};

const TRIAGE_COLOR: Record<AiTriage, string> = {
  change_case: 'blue',
  suspected_defect: 'red',
  insufficient_input: 'default',
  no_change: 'default',
};

function normalizeSteps(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((step) => String(step ?? '').trim()).filter(Boolean);
  return String(value ?? '')
    .split(/\r?\n/)
    .map((step) => step.trim())
    .filter(Boolean);
}

function renderValue(value: string | string[]): string {
  return Array.isArray(value)
    ? value.map((step, index) => `${index + 1}. ${step}`).join('\n')
    : String(value || '（空）');
}

function isSelectable(result: AiResult): boolean {
  if (result.triage !== 'change_case' || !result.changes.length) return false;
  // 用例库与轮次快照不一致时建议逐条维护，避免批量覆盖看不到的新内容
  return !result.warnings?.some((warning) => warning.includes('不一致'));
}

export function CaseBatchMaintainModal({
  open,
  roundId,
  cases,
  executedCaseIds,
  userName,
  userRole,
  isSystemAdmin,
  onClose,
  onApplied,
}: Props) {
  const { message } = AntApp.useApp();
  const [instruction, setInstruction] = useState('');
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [applyProgress, setApplyProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');
  const cancelRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setInstruction('');
    setRows([]);
    setGenerating(false);
    setApplying(false);
    setProgress({ done: 0, total: 0 });
    setApplyProgress({ done: 0, total: 0 });
    setError('');
    cancelRef.current = false;
  }, [open]);

  const editableCases = useMemo(() => cases.filter((item) => (
    userRole === 'admin'
    || isSystemAdmin
    || String(item.author || '').trim() === String(userName || '').trim()
  )), [cases, userRole, isSystemAdmin, userName]);
  const skippedCount = cases.length - editableCases.length;
  const targets = editableCases.slice(0, MAX_BATCH_CASES);
  const truncated = editableCases.length > MAX_BATCH_CASES;

  const selectedCount = rows.filter((row) => (
    row.selected && !row.applied && row.result?.triage === 'change_case' && row.result.changes.length > 0
  )).length;
  const selectableCount = rows.filter((row) => (
    !row.applied && row.result && isSelectable(row.result)
  )).length;
  const selectAll = () => setRows((prev) => prev.map((row) => (
    !row.applied && row.result && isSelectable(row.result) ? { ...row, selected: true } : row
  )));

  const generate = async () => {
    const text = instruction.trim();
    if (!text) {
      setError('请先输入一句维护说明');
      return;
    }
    if (!targets.length) {
      setError('没有可编辑的用例');
      return;
    }
    cancelRef.current = false;
    setGenerating(true);
    setError('');
    setRows(targets.map((caseItem) => ({ caseItem, result: null, error: '', selected: false, applyError: '', applied: false })));
    setProgress({ done: 0, total: targets.length });
    for (let index = 0; index < targets.length; index += 1) {
      if (cancelRef.current) break;
      setProgress({ done: index, total: targets.length });
      try {
        const data = await generateBatchMaintainDraft(roundId, targets[index].id, text);
        setRows((prev) => prev.map((row, rowIndex) => (rowIndex === index
          ? { ...row, result: data }
          : row)));
      } catch (requestError: any) {
        setRows((prev) => prev.map((row, rowIndex) => (rowIndex === index
          ? { ...row, error: errorText(requestError, '生成失败') }
          : row)));
      }
    }
    setProgress((prev) => ({ ...prev, done: cancelRef.current ? prev.done : targets.length }));
    setGenerating(false);
  };

  const applySelected = async () => {
    const selected = rows.filter((row) => (
      row.selected && !row.applied && row.result?.triage === 'change_case' && row.result.changes.length > 0
    ));
    if (!selected.length) return;
    setApplying(true);
    setApplyProgress({ done: 0, total: selected.length });
    let succeeded = 0;
    let failed = 0;
    for (let index = 0; index < selected.length; index += 1) {
      const row = selected[index];
      const result = row.result!;
      const content = {
        title: String(row.caseItem.title || ''),
        precondition: String(row.caseItem.precondition || ''),
        steps: normalizeSteps(row.caseItem.steps),
        expected: String(row.caseItem.expected || ''),
      };
      for (const change of result.changes) {
        if (change.field === 'steps') content.steps = change.new as string[];
        else content[change.field] = String(change.new);
      }
      const executed = executedCaseIds.includes(row.caseItem.id);
      try {
        const data = await saveBatchCaseContent(roundId, row.caseItem.id, {
          ...content,
          sync_round_snapshot: !executed,
          expected_updated_at: row.caseItem.updated_at || undefined,
          suggestion_id: result.id || undefined,
        });
        succeeded += 1;
        setRows((prev) => prev.map((item) => (item.caseItem.id === row.caseItem.id
          ? { ...item, applied: true, applyError: '' }
          : item)));
        onApplied({
          caseId: row.caseItem.id,
          ...content,
          updated_at: String(data.updated_at || ''),
          snapshot_synced: Boolean(data.snapshot_synced),
        });
      } catch (requestError: any) {
        failed += 1;
        setRows((prev) => prev.map((item) => (item.caseItem.id === row.caseItem.id
          ? { ...item, applyError: errorText(requestError, '保存失败') }
          : item)));
      }
      setApplyProgress({ done: index + 1, total: selected.length });
    }
    setApplying(false);
    message.success(`批量维护完成：成功 ${succeeded} 条${failed ? `，失败 ${failed} 条` : ''}`);
  };

  const footer = (
    <div className="exec-maintain-footer">
      {generating ? (
        <Button onClick={() => { cancelRef.current = true; }}>停止生成</Button>
      ) : (
        <Button onClick={onClose} disabled={applying}>关闭</Button>
      )}
      <Button
        type="primary"
        disabled={!selectedCount || generating || applying}
        loading={applying}
        onClick={() => void applySelected()}
      >
        应用所选（{selectedCount}）
      </Button>
    </div>
  );

  return (
    <Modal
      title={`AI 批量维护${targets.length ? `（${targets.length} 条）` : ''}`}
      open={open}
      width={860}
      onCancel={() => { if (!generating && !applying) onClose(); }}
      maskClosable={false}
      footer={footer}
      destroyOnHidden
    >
      <div className="exec-maintain-body">
        {skippedCount > 0 && <Alert type="info" showIcon message={`${skippedCount} 条用例无权编辑，已跳过`} />}
        {truncated && <Alert type="warning" showIcon message={`本次只处理前 ${MAX_BATCH_CASES} 条，剩余请分批处理`} />}
        {error && <Alert type="error" showIcon message={error} />}
        <label className="exec-maintain-field">
          <span>维护说明（单批最多 {MAX_BATCH_CASES} 条）</span>
          <Input.TextArea
            value={instruction}
            autoSize={{ minRows: 1, maxRows: 3 }}
            maxLength={2000}
            disabled={generating || applying}
            placeholder="例如：实际只支持正整数，预期写错了，标题也一起改"
            onChange={(event) => { setInstruction(event.target.value); setError(''); }}
          />
        </label>
        <div className="exec-batch-actions">
          <Button type="primary" loading={generating} disabled={!instruction.trim() || !targets.length || applying} onClick={() => void generate()}>
            {rows.length ? '重新生成' : '生成建议'}
          </Button>
          {selectableCount > 0 && !generating && !applying && (
            <Button size="small" onClick={selectAll}>全选可应用（{selectableCount}）</Button>
          )}
          {generating && (
            <span className="exec-batch-progress">
              <Spin size="small" /> 生成中 {progress.done}/{progress.total}
            </span>
          )}
          {applying && <span className="exec-batch-progress">保存中 {applyProgress.done}/{applyProgress.total}</span>}
        </div>
        {(generating || applying) && (
          <Progress
            percent={applying
              ? (applyProgress.total ? Math.round((applyProgress.done / applyProgress.total) * 100) : 0)
              : (progress.total ? Math.round((progress.done / progress.total) * 100) : 0)}
            showInfo={false}
            size="small"
          />
        )}

        {rows.length ? (
          <div className="exec-batch-list">
            {rows.map((row) => {
              const result = row.result;
              const executed = executedCaseIds.includes(row.caseItem.id);
              return (
                <article className="exec-batch-item" key={row.caseItem.key || row.caseItem.id}>
                  <div className="exec-batch-item-head">
                    <Checkbox
                      checked={row.selected}
                      disabled={!result || !isSelectable(result) || generating || applying || row.applied}
                      onChange={(event) => setRows((prev) => prev.map((item) => (item.caseItem.id === row.caseItem.id
                        ? { ...item, selected: event.target.checked }
                        : item)))}
                    />
                    <strong className="exec-batch-item-title">{row.caseItem.title || `用例 #${row.caseItem.id}`}</strong>
                    {result && <Tag color={TRIAGE_COLOR[result.triage]}>{TRIAGE_LABEL[result.triage]}</Tag>}
                    {executed && <Tag>仅更新用例库</Tag>}
                    {row.applied && <Tag color="success">已应用</Tag>}
                  </div>
                  {!result && !row.error && <div className="exec-batch-note">等待生成…</div>}
                  {row.error && <Alert type="error" showIcon message={row.error} />}
                  {result?.warnings?.length ? <div className="exec-batch-warning">{result.warnings.join('；')}</div> : null}
                  {result?.triage === 'change_case' && result.changes.length > 0 && (
                    <details className="exec-batch-diff">
                      <summary>查看修改（{result.changes.length} 个字段）</summary>
                      {result.changes.map((change: AiChange) => (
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
                    </details>
                  )}
                  {result && result.triage !== 'change_case' && (
                    <div className="exec-batch-note">{result.notes.join('；') || '—'}</div>
                  )}
                  {row.applyError && <Alert type="error" showIcon message={row.applyError} />}
                </article>
              );
            })}
          </div>
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="输入说明后生成批量建议" />
        )}
      </div>
    </Modal>
  );
}
