/**
 * 需求覆盖对账弹窗（v2，三级追溯）：
 * 1. 原文条目 → 需求点：归不到任何需求点才算「原文未提取」；
 * 2. 需求点 → 测试点：没有测试点直接证据的条目归入「点内待确认」，不再武断判成遗漏；
 * 3. 测试点 → 用例：单独列出没有关联任何用例的测试点，并给出关联/生成动作。
 *
 * 每个缺口都提供收尾路径：补测试点（带回工作台手动补充）、标记非测试内容、关联已有用例、按需求点生成用例。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App as AntApp, Button, Collapse, Input, Modal, Select, Spin, Tag } from 'antd';
import { LinkOutlined, PlusOutlined, ReloadOutlined, RobotOutlined } from '@ant-design/icons';
import { applyCaseLinks, ignoreCoverageSegment, previewCaseLinks, runCoverageAudit } from '../api/coverageAudit';
import { CoverageAuditResultView } from './CoverageAuditSections';

import type {
  CaseLinkSuggestion,
  CoverageAuditResult,
  CoverageAuditSegment,
  CoverageCaseGap,
  CoveragePointGap,
} from '../model/types';
import { errorText } from '../../../shared/lib/errorText';

interface CoverageAuditModalProps {
  open: boolean;
  requirementId: number | null;
  docName: string;
  projectId: number | null;
  requirementPoints: Array<{ id: number; title: string }>;
  onClose: () => void;
  /** 把原文片段带回工作台「手动补充」；父组件负责插入行并提示保存 */
  onAddTestPoint?: (prefill: {
    title: string;
    expected?: string;
    source_excerpt: string;
    requirement_point_id: number | null;
    requirement_point_title: string | null;
  }) => void;
  /** 按需求点整组生成用例；父组件负责选择测试点并走生成任务 */
  onGenerateCasesForPoint?: (pointId: number, pointTitle: string) => void;
}

export function CoverageAuditModal({
  open,
  requirementId,
  docName,
  projectId,
  requirementPoints,
  onClose,
  onAddTestPoint,
  onGenerateCasesForPoint,
}: CoverageAuditModalProps) {
  const { message, modal: confirmModal } = AntApp.useApp();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CoverageAuditResult | null>(null);
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [createSegment, setCreateSegment] = useState<CoverageAuditSegment | null>(null);
  const [createTitle, setCreateTitle] = useState('');
  const [createExpected, setCreateExpected] = useState('');
  const [createPointId, setCreatePointId] = useState<number | null>(null);
  const [createSource, setCreateSource] = useState('');
  const [linkPreview, setLinkPreview] = useState<{ pointTitle: string; suggestions: CaseLinkSuggestion[] } | null>(null);
  const [linkApplying, setLinkApplying] = useState(false);

  const run = useCallback(async (force: boolean) => {
    if (!requirementId) return;
    setLoading(true);
    setError(null);
    try {
      const response = await runCoverageAudit(requirementId, force);
      setResult(response.data);
    } catch (err) {
      setError(errorText(err, '覆盖对账失败，请稍后重试'));
    } finally {
      setLoading(false);
    }
  }, [requirementId]);

  useEffect(() => {
    if (open && requirementId) void run(false);
    if (!open) {
      setError(null);
      setResult(null);
      setCreateSegment(null);
      setLinkPreview(null);
      setActionKey(null);
    }
  }, [open, requirementId, run]);

  const summary = result?.summary;
  const gaps = useMemo(() => result?.segments.filter((segment) => segment.status === 'gap') ?? [], [result]);
  const reviews = useMemo(() => result?.segments.filter((segment) => segment.status === 'review') ?? [], [result]);
  const nonTestable = useMemo(() => result?.segments.filter((segment) => segment.status === 'non_testable') ?? [], [result]);
  const covered = useMemo(() => result?.segments.filter((segment) => segment.status === 'covered') ?? [], [result]);
  const caseGapGroups = useMemo(() => {
    const groups = new Map<number, { pointId: number; pointTitle: string; caseCount: number; items: CoverageCaseGap[] }>();
    for (const gap of result?.case_gaps ?? []) {
      if (!groups.has(gap.requirement_point_id)) {
        groups.set(gap.requirement_point_id, {
          pointId: gap.requirement_point_id,
          pointTitle: gap.requirement_point_title,
          caseCount: gap.point_case_count,
          items: [],
        });
      }
      groups.get(gap.requirement_point_id)!.items.push(gap);
    }
    return [...groups.values()].sort((left, right) => right.items.length - left.items.length);
  }, [result]);

  const openCreate = (segment: CoverageAuditSegment) => {
    if (!onAddTestPoint) {
      message.warning('当前工作台没有接入手动补充入口');
      return;
    }
    setCreateSegment(segment);
    setCreateTitle(segment.text.replace(/^\s*(?:\d+[.、)．]|[-•·])\s*/, '').slice(0, 300));
    setCreateExpected('');
    setCreatePointId(segment.requirement_point_ids[0] ?? null);
    setCreateSource(segment.text.slice(0, 2_000));
  };

  const submitCreate = () => {
    if (!createSegment) return;
    const title = createTitle.trim();
    if (!title) {
      message.warning('请填写测试点标题');
      return;
    }
    const pointTitle = createPointId == null
      ? null
      : requirementPoints.find((point) => point.id === createPointId)?.title ?? null;
    onAddTestPoint?.({
      title,
      expected: createExpected.trim() || undefined,
      source_excerpt: createSource,
      requirement_point_id: createPointId,
      requirement_point_title: pointTitle,
    });
    setCreateSegment(null);
  };

  const markIgnored = async (segment: CoverageAuditSegment) => {
    if (!projectId || !requirementId) {
      message.error('缺少项目或需求信息，无法保存处置');
      return;
    }
    confirmModal.confirm({
      title: '标记为非测试内容',
      content: '该片段会从「疑似遗漏 / 点内待确认」移入「非测试内容」，重新对账时仍保留此处置。',
      okText: '确认标记',
      cancelText: '取消',
      onOk: async () => {
        setActionKey(`ignore:${segment.no}`);
        try {
          await ignoreCoverageSegment({
            project_id: projectId,
            requirement_id: requirementId,
            segment_no: segment.no,
            segment_text: segment.text,
            status: 'ignored',
            note: '人工确认：该片段为非测试内容',
          });
          message.success('已标记为非测试内容');
          await run(false);
        } finally {
          setActionKey(null);
        }
      },
    });
  };

  const linkCases = async (group: { pointId: number; pointTitle: string }) => {
    if (!projectId || !requirementId) {
      message.error('缺少项目或需求信息，无法关联用例');
      return;
    }
    setActionKey(`link:${group.pointId}`);
    try {
      const { data } = await previewCaseLinks({
        project_id: projectId,
        requirement_id: requirementId,
        requirement_point_id: group.pointId,
      });
      if (!data.suggestions.length) {
        message.info('没有找到可自动关联的已有用例，请使用「生成用例」补齐');
        return;
      }
      setLinkPreview({ pointTitle: group.pointTitle, suggestions: data.suggestions });
    } catch (err) {
      message.error(errorText(err, '关联已有用例失败'));
    } finally {
      setActionKey(null);
    }
  };

  const applyLinkPreview = async () => {
    if (!linkPreview || !projectId || !requirementId) return;
    setLinkApplying(true);
    try {
      const applied = await applyCaseLinks({
        project_id: projectId,
        requirement_id: requirementId,
        suggestions: linkPreview.suggestions.map(({ test_point_id, case_id }) => ({ test_point_id, case_id })),
      });
      message.success(`已关联 ${applied.data.linked} 条用例${applied.data.invalid.length ? `，${applied.data.invalid.length} 条无效已跳过` : ''}`);
      setLinkPreview(null);
      await run(false);
    } catch (err) {
      message.error(errorText(err, '应用关联失败'));
    } finally {
      setLinkApplying(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onCancel={onClose}
        width={860}
        title={<>覆盖对账<span className="requirements-audit-doc">{docName}</span></>}
        footer={[
          <Button key="rerun" icon={<ReloadOutlined />} loading={loading} onClick={() => void run(true)}>重新对账</Button>,
          <Button key="close" type="primary" onClick={onClose}>关闭</Button>,
        ]}
      >
        {loading && (
          <div className="requirements-audit-loading">
            <Spin />
            <span>正在按「原文→需求点→测试点→用例」三级核对，最长约半分钟…</span>
          </div>
        )}
        {!loading && error && (
          <Alert
            type="error"
            showIcon
            message="覆盖对账失败"
            description={error}
            action={<Button size="small" onClick={() => void run(false)}>重试</Button>}
          />
        )}
        {!loading && !error && result && summary && (
          <>
            <CoverageAuditResultView
              summary={summary}
              result={result}
              gaps={gaps}
              reviews={reviews}
              nonTestable={nonTestable}
              covered={covered}
              caseGapGroups={caseGapGroups}
              actionKey={actionKey}
              onAdd={openCreate}
              onIgnore={(segment) => void markIgnored(segment)}
              onLinkCases={(group) => void linkCases(group)}
              onGenerateCasesForPoint={onGenerateCasesForPoint}
            />
          </>
        )}
      </Modal>

      <Modal
        open={Boolean(linkPreview)}
        title={`关联已有用例：${linkPreview?.pointTitle || ''}`}
        width={760}
        onCancel={() => setLinkPreview(null)}
        footer={[
          <Button key="cancel" onClick={() => setLinkPreview(null)}>取消</Button>,
          <Button key="apply" type="primary" loading={linkApplying} onClick={() => void applyLinkPreview()}>
            应用 {linkPreview?.suggestions.length || 0} 条关联
          </Button>,
        ]}
      >
        <Alert
          className="requirements-audit-note"
          type="info"
          showIcon
          message="以下为同需求点下最相似的已有用例，请核对后再应用"
          description="相似度来自测试点与用例的标题/正文文本比对；关联只写入测试点—用例追溯关系，不修改用例内容。"
        />
        <div className="requirements-audit-link-list">
          {linkPreview?.suggestions.map((suggestion) => (
            <div key={suggestion.test_point_id} className="requirements-audit-link-item">
              <div className="requirements-audit-link-point">{suggestion.test_point_title}</div>
              <div className="requirements-audit-link-case">
                <span>{suggestion.case_title}</span>
                <Tag color={suggestion.similarity >= 0.8 ? 'green' : suggestion.similarity >= 0.6 ? 'blue' : 'orange'}>
                  {Math.round(suggestion.similarity * 100)}%
                </Tag>
              </div>
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={Boolean(createSegment)}
        title="补测试点"
        width={620}
        onCancel={() => setCreateSegment(null)}
        footer={[
          <Button key="cancel" onClick={() => setCreateSegment(null)}>取消</Button>,
          <Button key="ok" type="primary" onClick={submitCreate}>带入工作台</Button>,
        ]}
      >
        <div className="requirements-audit-form">
          <label>测试点标题</label>
          <Input value={createTitle} onChange={(event) => setCreateTitle(event.target.value)} maxLength={300} showCount />
          <label>归属需求点</label>
          <Select
            allowClear
            value={createPointId}
            placeholder="未归类"
            options={requirementPoints.map((point) => ({ value: point.id, label: point.title }))}
            onChange={(value) => setCreatePointId(value == null ? null : Number(value))}
          />
          <label>预期结果</label>
          <Input.TextArea value={createExpected} onChange={(event) => setCreateExpected(event.target.value)} autoSize={{ minRows: 2, maxRows: 4 }} maxLength={2_000} />
          <label>原文依据</label>
          <Input.TextArea value={createSource} readOnly autoSize={{ minRows: 3, maxRows: 6 }} />
          <div className="requirements-audit-form-hint">确认后会把这条内容带入工作台的「手动补充」行，核对字段后点击「保存测试点」才会落库。</div>
        </div>
      </Modal>
    </>
  );
}
