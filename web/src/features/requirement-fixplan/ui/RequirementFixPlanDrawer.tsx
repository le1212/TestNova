/** 第 2 层纠偏计划抽屉：构建 AI 计划 → 用户按操作勾选 → 事务应用到存量需求点。
 *  两种构建模式：「对齐原文」把需求点与原文对齐；「按体检修复」以体检报告为输入逐条修复并循环复检。
 *  构建不写数据；应用只提交勾选项（前端自动分批），删除默认不勾选，应用过的操作置灰并移出计数。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntApp, Button, Checkbox, Drawer, Empty, Segmented, Spin, Tag, Tooltip } from 'antd';
import { RobotOutlined, SafetyOutlined } from '@ant-design/icons';
import { applyRequirementFixPlan, buildRequirementFixPlan } from '../api/fixPlan';
import { readRequirementAudit } from '../../../entities/requirement';
import type { ApplyPlanResult, FixOp, FixPlan, QualityFixPlanResponse } from '../../../entities/requirement';

const OP_LABEL: Record<FixOp['op'], string> = { update: '更新', merge: '合并', split: '拆分', create: '新增', delete: '删除' };

/** 单批提交的操作数：低于服务端 300 条守卫，勾选超量时前端自动分批串行应用，用户无需手动分批。 */
const APPLY_CHUNK = 100;

type PlanMode = 'align' | 'quality';

const PLAN_MODES: Array<{ value: PlanMode; label: string }> = [
  { value: 'align', label: '对齐原文' },
  { value: 'quality', label: '按体检修复' },
];

interface AuditSnapshot {
  issue_count: number;
  score: number;
}

/** 只有删除默认不勾选（含已确认点的删除）；更新/合并/新增默认勾选，已确认点改动仍带标签提示。 */
function defaultChecked(ops: FixOp[]): Set<number> {
  const checked = new Set<number>();
  ops.forEach((op, index) => {
    if (op.op === 'delete') return;
    checked.add(index);
  });
  return checked;
}

interface RequirementFixPlanDrawerProps {
  open: boolean;
  docId: number | null;
  docName: string;
  onClose: () => void;
  /** 应用成功后由父组件刷新需求点/体检/文档统计 */
  onApplied: () => void;
}

export default function RequirementFixPlanDrawer({ open, docId, docName, onClose, onApplied }: RequirementFixPlanDrawerProps) {
  const { message } = AntApp.useApp();
  const [plan, setPlan] = useState<FixPlan | null>(null);
  const [building, setBuilding] = useState(false);
  const [applying, setApplying] = useState(false);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  /** 已应用的操作下标：置灰并移出勾选，避免应用后列表原样不动、看不出哪些生效 */
  const [applied, setApplied] = useState<Set<number>>(new Set());
  const [result, setResult] = useState<ApplyPlanResult | null>(null);
  /** 分批应用进度：应用中按钮显示「应用中 已完成/总数」 */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [mode, setMode] = useState<PlanMode>('align');
  /** 体检基线（构建时）与应用后复检，供结果面板展示前后对比 */
  const [auditBaseline, setAuditBaseline] = useState<AuditSnapshot | null>(null);
  const [auditAfter, setAuditAfter] = useState<AuditSnapshot | null>(null);
  const requestSeq = useRef(0);

  const fetchAudit = useCallback(async (docIdSnapshot: number): Promise<AuditSnapshot | null> => {
    try {
      const { data } = await readRequirementAudit(docIdSnapshot);
      return { issue_count: data.report.issue_count, score: data.report.score };
    } catch {
      return null;
    }
  }, []);

  const buildPlan = useCallback(async (planMode: PlanMode, force = false) => {
    if (!docId) return;
    const seq = ++requestSeq.current;
    setBuilding(true);
    setResult(null);
    setAuditBaseline(null);
    setAuditAfter(null);
    try {
      const { data } = await buildRequirementFixPlan(docId, planMode, force);
      if (seq !== requestSeq.current) return;
      setPlan(data.plan);
      setChecked(defaultChecked(data.plan.ops));
      setApplied(new Set());
      // 体检基线：质量模式响应自带，对齐模式补一次纯内存体检（用于应用后对比）
      const baseline = data.audit ?? (await fetchAudit(docId));
      if (seq !== requestSeq.current) return;
      if (baseline) setAuditBaseline(baseline);
      const { summary } = data.plan;
      const netText = summary.net ? `，预计需求点净${summary.net > 0 ? '增' : '减'} ${Math.abs(summary.net)}` : '';
      message.success(
        `${summary.cached ? '已命中缓存（原文与需求点未变），' : ''}已生成${planMode === 'quality' ? '体检修复' : '纠偏'}计划：更新 ${summary.updates}、合并 ${summary.merges}（吸收 ${summary.absorbed} 条）、拆分 ${summary.splits}、新增 ${summary.creates}、删除 ${summary.deletes}${netText}`
      );
    } catch {
      // 全局拦截器已弹错；过期请求（seq 不符）本来就不该有任何反馈
    } finally {
      if (seq === requestSeq.current) setBuilding(false);
    }
  }, [docId, fetchAudit, message]);

  useEffect(() => {
    if (!open) return;
    setPlan(null);
    setResult(null);
    setChecked(new Set());
    setApplied(new Set());
    setMode('align');
    setAuditBaseline(null);
    setAuditAfter(null);
    void buildPlan('align');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, docId]);

  const switchMode = (next: PlanMode) => {
    if (next === mode || building || applying) return;
    setMode(next);
    void buildPlan(next);
  };

  const toggle = (index: number) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const applySelected = async () => {
    if (!docId || !plan) return;
    const selectedIndexes = plan.ops.map((_, index) => index).filter((index) => checked.has(index));
    if (!selectedIndexes.length) {
      message.warning('请先勾选要应用的操作');
      return;
    }
    setApplying(true);
    setProgress({ done: 0, total: selectedIndexes.length });
    const total: ApplyPlanResult = { updated: 0, created: 0, deleted: 0, merged: 0, absorbed: 0, splits: 0, skipped: [] };
    let done = 0;
    try {
      for (let start = 0; start < selectedIndexes.length; start += APPLY_CHUNK) {
        const batch = selectedIndexes.slice(start, start + APPLY_CHUNK);
        const { data } = await applyRequirementFixPlan(docId, batch.map((index) => plan.ops[index]));
        total.updated += data.result.updated;
        total.created += data.result.created;
        total.deleted += data.result.deleted;
        total.merged += data.result.merged;
        total.absorbed += data.result.absorbed;
        total.skipped.push(...data.result.skipped);
        done += batch.length;
        setResult({ ...total, skipped: [...total.skipped] });
        // 本批提交的全部勾选项标记为已处理（服务端去重跳过的本就是已应用过的重复项），移出勾选与计数
        setApplied((prev) => new Set([...prev, ...batch]));
        setChecked((prev) => {
          const next = new Set(prev);
          batch.forEach((index) => next.delete(index));
          return next;
        });
        setProgress({ done, total: selectedIndexes.length });
      }
      message.success(
        `已应用 ${done} 项：更新 ${total.updated}、合并 ${total.merged}（吸收 ${total.absorbed}）、新增 ${total.created}、删除 ${total.deleted}${total.splits ? `、拆分 ${total.splits}` : ''}${total.skipped.length ? `，跳过 ${total.skipped.length}` : ''}`
      );
      if (docId) setAuditAfter(await fetchAudit(docId));
      onApplied();
    } catch (caughtError: unknown) {
      // 全局拦截器已弹出错误本身；这里只在「已应用部分项后中断」时追加进度语义的完整提示
      if (done > 0) {
        message.warning(`已应用 ${done}/${selectedIndexes.length} 项后中断，剩余项可再次点击「应用选中」继续`);
      }
      if (done > 0) {
        if (docId) setAuditAfter(await fetchAudit(docId));
        onApplied();
      }
    } finally {
      setApplying(false);
      setProgress(null);
    }
  };

  const groups: Array<{ op: FixOp['op']; items: Array<{ op: FixOp; index: number }> }> = (['update', 'merge', 'split', 'create', 'delete'] as const)
    .map((op) => ({ op, items: plan ? plan.ops.map((item, index) => ({ op: item, index })).filter((entry) => entry.op.op === op) : [] }))
    .filter((group) => group.items.length);

  return (
    <Drawer
      className="requirements-fixplan-drawer"
      title={(
        <span className="fixplan-title">
          AI 纠偏计划<span className="fixplan-title-doc">{docName}</span>
        </span>
      )}
      open={open}
      onClose={onClose}
      width="min(720px, calc(100vw - 32px))"
      destroyOnHidden
      extra={
        <div className="fixplan-extra">
          <Segmented size="small" disabled={building || applying} value={mode} options={PLAN_MODES} onChange={(value) => switchMode(value as PlanMode)} />
          {plan && !building && !applying ? <Button size="small" icon={<RobotOutlined />} onClick={() => void buildPlan(mode, true)}>重新生成</Button> : null}
        </div>
      }
      footer={plan && plan.ops.length ? (
        <div className="fixplan-footer">
          <span className="muted" style={{ fontSize: 12 }}>
            {applied.size > 0 ? `已应用 ${applied.size} 项（已置灰）· ` : ''}已勾选 {checked.size} / {plan.ops.length} 项 · 删除默认不勾选，应用只提交勾选项
          </span>
          <Button type="primary" size="small" loading={applying} disabled={!checked.size} onClick={() => void applySelected()}>
            {applying && progress
              ? `应用中 ${progress.done}/${progress.total}`
              : applied.size > 0 && !checked.size ? '全部已应用' : `应用选中（${checked.size}）`}
          </Button>
        </div>
      ) : null}
    >
      {building && (
        <div className="fixplan-building">
          <Spin />
          <p>正在按章节原文重建需求点，并与现有需求点做语义比对，通常需要几十秒…</p>
        </div>
      )}

      {!building && result && (
        <div className="fixplan-result">
          <SafetyOutlined />
          <b>已应用：更新 {result.updated}、合并 {result.merged}（吸收 {result.absorbed}）、新增 {result.created}、删除 {result.deleted}{result.splits ? `、拆分 ${result.splits}` : ''}</b>
          {result.skipped.length > 0 && <span>跳过 {result.skipped.length} 项：{result.skipped.slice(0, 3).join('；')}{result.skipped.length > 3 ? '…' : ''}</span>}
          {auditBaseline && auditAfter && (
            <span>
              体检复检：问题 {auditBaseline.issue_count} → {auditAfter.issue_count}，分数 {auditBaseline.score} → {auditAfter.score}
              {auditAfter.issue_count === 0 ? '，全部处理完' : ''}
            </span>
          )}
          <span className="muted">左侧需求点列表已刷新{applied.size < (plan?.ops.length ?? 0) ? '，可调整剩余勾选后再次应用' : ''}。</span>
          <div className="fixplan-result-actions">
            {mode === 'quality' && auditAfter && auditAfter.issue_count > 0 && (
              <Button size="small" type="primary" ghost onClick={() => void buildPlan('quality')}>继续修复剩余 {auditAfter.issue_count} 个问题</Button>
            )}
            <Button size="small" type="primary" ghost onClick={onClose}>完成并关闭</Button>
          </div>
        </div>
      )}

      {!building && !plan && <Empty description="暂无计划" className="fixplan-empty" />}

      {!building && plan && !plan.ops.length && (
        <div className="fixplan-clean">
          <SafetyOutlined />
          <b>AI 归一化结果与现状一致，无需纠偏</b>
          <span className="muted">对照需求点 {plan.summary.existing} 个，AI 输出 {plan.summary.ai_points} 个，全部匹配且无字段差异。</span>
        </div>
      )}

      {!building && plan && plan.ops.length ? (
        <>
          {plan.summary.cached && (
            <div className="fixplan-cached-note">
              本计划来自缓存（生成于 {plan.summary.cached_at || '此前'}）：原文与需求点未变化，未重新调用模型；点右上角「重新生成」可强制重新分析。
            </div>
          )}
          {plan.summary.warnings.length > 0 && (
            <div className="fixplan-warnings">
              {plan.summary.warnings.map((warning, warningIndex) => <p key={warningIndex}>{warning}</p>)}
            </div>
          )}
          {plan.summary.updates === 0 && plan.summary.creates > 0 && plan.summary.existing > 0 && (
            <div className="fixplan-warnings">
              AI 输出与现有 {plan.summary.existing} 个需求点几乎没有匹配（含语义比对）——若原文确实如此则为拆分新增。
              应用新增前请逐条核对，避免产生语义重复的需求点（不会删除任何现有需求点）。
            </div>
          )}
          {groups.map((group) => (
            <section className="fixplan-group" key={group.op}>
              <div className={`fixplan-group-head is-${group.op}`}>
                <span>{OP_LABEL[group.op]}</span>
                <i>{group.items.length}</i>
              </div>
              {group.items.map(({ op, index }) => {
                const isApplied = applied.has(index);
                return (
                <div className="fixplan-item" key={`${op.op}-${op.point_id ?? op.point?.title ?? index}`}>
                  <Checkbox checked={!isApplied && checked.has(index)} disabled={isApplied} onChange={() => toggle(index)} aria-label={`选择${OP_LABEL[op.op]}操作`} />
                  <div className="fixplan-item-body">
                    <div className="fixplan-item-head">
                      <Tag className={`fixplan-op-tag is-${op.op}`}>{OP_LABEL[op.op]}</Tag>
                      <span className="fixplan-item-title">
                        {op.op === 'create' ? op.point?.title : op.point_title}
                      </span>
                      {op.on_confirmed && <Tag className="fixplan-confirmed-tag">已确认点</Tag>}
                      {isApplied && <Tag className="fixplan-applied-tag">已应用</Tag>}
                    </div>
                    {op.op === 'merge' && (
                      <div className="fixplan-diff">
                        <p><b>并入</b><span className="fixplan-old">{(op.absorb_titles || []).join('、')}</span></p>
                      </div>
                    )}
                    {op.op === 'split' && (
                      <div className="fixplan-diff">
                        <p><b>原描述</b><span className="fixplan-old">{op.old?.description || op.evidence || '（原描述）'}</span></p>
                        <p><b>拆为</b><span className="fixplan-new">{(op.points || []).length} 条独立需求点（第一条回写原点，其余新增）</span></p>
                        {(op.points || []).map((part, partIndex) => (
                          <p key={partIndex}><b>{partIndex + 1}.</b><span className="fixplan-new"><i>{part.title}</i>{part.description ? `：${part.description}` : ''}</span></p>
                        ))}
                      </div>
                    )}
                    {(op.op === 'update' || op.op === 'merge') && op.fields && (
                      <div className="fixplan-diff">
                        {op.fields.title !== undefined && <p><b>标题</b><span className="fixplan-old">{op.point_title}</span><span className="fixplan-new">{op.fields.title}</span></p>}
                        {op.fields.description !== undefined && (
                          <p>
                            <b>描述</b>
                            <span className="fixplan-old">{op.old?.description || op.evidence || '（原描述）'}</span>
                            <span className="fixplan-new">{op.fields.description}</span>
                          </p>
                        )}
                        {op.fields.priority !== undefined && <p><b>优先级</b><span className="fixplan-old">{op.old?.priority || 'P2'}</span><span className="fixplan-new">{op.fields.priority}</span></p>}
                        {op.fields.category !== undefined && <p><b>分类</b><span className="fixplan-old">{op.old?.category || '未分类'}</span><span className="fixplan-new">{op.fields.category}</span></p>}
                      </div>
                    )}
                    {op.op === 'create' && op.point && (
                      <div className="fixplan-diff"><p><b>描述</b><span className="fixplan-new">{op.point.description || '（无）'}</span></p></div>
                    )}
                    {op.op === 'delete' && op.evidence && (
                      <div className="fixplan-diff"><p><b>原文内容</b><span className="fixplan-old">{op.evidence}</span></p></div>
                    )}
                    <Tooltip title={op.reason}>
                      <p className="fixplan-reason">{op.reason}</p>
                    </Tooltip>
                  </div>
                </div>
                );
              })}
            </section>
          ))}
        </>
      ) : null}
    </Drawer>
  );
}
