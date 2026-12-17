import { Fragment, useEffect, useState } from 'react';
import { Alert, App as AntApp, Badge, Breadcrumb, Button, Card, Descriptions, Drawer, Empty, Form, Input, InputNumber, List, Modal, Select, Space, Spin, Steps, Tag, Tabs, Timeline, Tooltip, Upload } from 'antd';
import { ArrowRightOutlined, DownOutlined, EditOutlined, ExportOutlined, LeftOutlined, MessageOutlined, RightOutlined, RollbackOutlined, ShareAltOutlined, UpOutlined, UploadOutlined } from '@ant-design/icons';
import { useNavigate, useParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  fetchDefectDetail,
  fetchDefectSla,
  fetchDefectCandidates,
  fetchCaseDetail,
  fetchDefectRegressionRounds,
  fetchDefectRegressionCases,
  createDefectRegression,
  updateDefect,
  transitionDefect,
  uploadDefectAttachment,
  deleteDefectAttachment,
} from '../api/defectDetail';
import { useDefectNeighbors } from '../model/useDefectNeighbors';
import StructuredEvidenceEditor from './StructuredEvidenceEditor';
import { errorText } from '../../../shared/lib/errorText';
import { isSystemAdmin } from '../../../shared/lib/permissions';
import { useStore } from '../../../entities/session';
import { CASE_STATUS_MAP } from '../../../entities/case';
import { RESULT_MAP } from '../../../entities/execution';
import { PageFrame, WorkspaceSection } from '../../../shared/ui';

import { DefectCommentsDrawer } from '../../../features/defect-comments';
import { DefectShareModal } from '../../../features/defect-share';
import { DefectAttachmentGallery } from '../../../entities/defect';
import { DefectAiSummary, DefectQualityCheck } from '../../../features/defect-insight';
import { evidenceFormValues, evidenceSnapshot, fetchDefectMeta } from '../../../entities/defect';
import { splitNumberedLines } from '../../../entities/case';
import { BROWSER_OPTIONS, DEVICE_OPTIONS, environmentLabel, FAST_CLOSE_RESOLUTION_TYPES, FAST_CLOSE_STATUSES, OS_OPTIONS, RESOLUTION_LABEL, normalizeSeverity, severityLabel, STATUS_ACTION_LABEL, STATUS_COLOR, STATUS_LABEL, withLegacyOption } from '../../../entities/defect';
import { FLOW_RULE_GROUPS, MAIN_FLOW } from '../config/flow';
import { TransitionModal } from '../../../features/defect-transition';

const CASE_TYPE_LABEL: Record<string, string> = { functional: '功能测试', api: '接口测试', performance: '性能测试', compatibility: '兼容性测试', security: '安全测试', ui: '界面测试' };
const REQUIREMENT_STATUS_LABEL: Record<string, string> = { open: '待梳理', clarifying: '澄清中', confirmed: '已确认' };
const EVENT_LABEL: Record<string, string> = {
  created: '创建缺陷', updated: '更新字段', status_changed: '状态流转', batch_updated: '批量更新',
  link_added: '添加关联', link_removed: '移除关联', comment_added: '发表评论', ai_applied: '应用智能建议',
  attachment_added: '上传附件', attachment_removed: '删除附件', regression_started: '发起回归验证',
};
/** 用例关联类型标签（P1.5）：found_by=发现来源（既有默认）、blocks=阻塞、relates=相关、duplicates=重复发现。 */
const CASE_RELATION_LABEL: Record<string, { label: string; color?: string }> = {
  found_by: { label: '发现来源' },
  blocks: { label: '阻塞', color: 'red' },
  relates: { label: '相关' },
  duplicates: { label: '重复发现', color: 'orange' },
};
const FLOW_INPUT_LABEL: Record<string, string> = {
  confirmation: '确认结论', transition_note: '处理说明', processing_note: '处理说明', fix_note: '修复说明',
  resolution: '解决结果', resolution_type: '解决类型', verification_note: '验证结论', verification_result: '验证结果',
  reopen_reason: '重开原因', defer_reason: '延期原因', invalid_reason: '判定依据', duplicate_of_defect_id: '主缺陷',
  target_fix_date: '计划修复日期', assignee_user_id: '负责人', verifier_user_id: '验证人', fixed_in_version_id: '修复版本', delegate_reason: '代办原因',
};
const INTERNAL_FLOW_KEYS = new Set(['node_info', 'metadata', 'input', 'migrated']);
/** 结构化证据中的长文本字段：展示时按行内序号与禅道「- 」子段拆行；其余字段短值不参与拆分。 */
const MULTILINE_EVIDENCE_KEYS = new Set(['steps', 'precondition', 'test_data', 'expected', 'actual', 'remark']);

function normalizeProblemDescription(detail: any): string {
  const description = String(detail?.description || '');
  if (detail?.source !== 'execution' || !description.includes('实际表现：')) return description;
  const actual = description.match(/实际表现：\s*([\s\S]*?)(?:\n\s*预期结果：|$)/)?.[1]?.trim();
  return actual || description;
}

function formatFlowInput(input: Record<string, unknown>, users: Array<{ id: number; display_name?: string; username?: string }>, versions: Array<{ id: number; name: string }>): string {
  return Object.entries(input)
    .filter(([key, value]) => Boolean(FLOW_INPUT_LABEL[key]) && !INTERNAL_FLOW_KEYS.has(key) && value !== undefined && value !== null && value !== '' && value !== false)
    .map(([key, value]) => {
      const label = FLOW_INPUT_LABEL[key];
      const user = key.endsWith('_user_id') ? users.find((item) => Number(item.id) === Number(value)) : undefined;
      const option = user?.display_name || user?.username || (key === 'fixed_in_version_id' ? versions.find((item) => Number(item.id) === Number(value))?.name : undefined);
      const displayValue = option || (key === 'resolution_type' ? RESOLUTION_LABEL[String(value)] || String(value) : String(value));
      const compactValue = String(displayValue).replace(/\s+/g, ' ').trim();
      return `${label}: ${compactValue.length > 140 ? `${compactValue.slice(0, 140)}…` : compactValue}`;
    })
    .join(' · ');
}

function FlowInput({ input, users, versions }: { input?: Record<string, unknown>; users: Array<{ id: number; display_name?: string; username?: string }>; versions: Array<{ id: number; name: string }> }) {
  if (!input) return null;
  const summary = formatFlowInput(input, users, versions);
  return summary ? <div className="muted">{summary}</div> : null;
}

const AUDIT_FIELD_LABEL: Record<string, string> = {
  title: '标题', description: '问题描述', severity: '严重程度', priority: '优先级', status: '状态', defect_type: '缺陷类型', environment: '环境说明',
  assignee_user_id: '负责人', verifier_user_id: '验证人', resolver_user_id: '解决人', found_in_version_id: '发现版本', fixed_in_version_id: '修复版本',
  target_fix_date: '计划修复日期', resolution: '解决结果', resolution_type: '解决类型', duplicate_of_defect_id: '主缺陷', labels: '标签',
  transition_note: '处理说明', verification_note: '验证结论', delegate_reason: '代办原因', source: '来源', kind: '关联类型', target_id: '关联对象', content: '评论内容',
  'snapshot.precondition': '前置条件', 'snapshot.test_data': '测试数据', 'snapshot.steps': '复现步骤', 'snapshot.expected': '预期结果', 'snapshot.actual': '实际结果', 'snapshot.remark': '备注', 'snapshot.module_id': '所属模块', 'snapshot.root_cause': '根因分析', 'snapshot.fix_note': '修复说明', 'snapshot.verification_result': '验证结果',
  'snapshot.environment.os': '操作系统', 'snapshot.environment.browser': '浏览器', 'snapshot.environment.device': '设备', 'snapshot.environment.build_version': '构建版本',
};
const AUDIT_IGNORED_FIELDS = new Set(['id', 'project_id', 'defect_no', 'created_at', 'updated_at', 'snapshot.attachments', 'snapshot.case_title', 'snapshot.external_id', 'snapshot.result', 'snapshot.executor', 'snapshot.executed_at', 'snapshot.version_name', 'snapshot.round_name']);
const USER_AUDIT_FIELDS = new Set(['assignee_user_id', 'verifier_user_id', 'resolver_user_id']);
const VERSION_AUDIT_FIELDS = new Set(['found_in_version_id', 'fixed_in_version_id']);
const LINK_KIND_LABEL: Record<string, string> = { case: '用例', execution: '执行记录', version: '版本', requirement: '需求' };

function auditSnapshot(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function flattenAuditSnapshot(value: unknown, prefix = ''): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { [prefix]: value };
  return Object.entries(value as Record<string, unknown>).reduce<Record<string, unknown>>((fields, [key, item]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (item && typeof item === 'object' && !Array.isArray(item)) Object.assign(fields, flattenAuditSnapshot(item, path));
    else fields[path] = item;
    return fields;
  }, {});
}

function equalAuditValue(before: unknown, after: unknown): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

function formatAuditValue(
  field: string,
  value: unknown,
  users: Array<{ id: number; display_name?: string; username?: string }>,
  versions: Array<{ id: number; name: string }>,
  modules: Array<{ id: number; name: string }>
): string {
  if (value === undefined || value === null || value === '') return '未填写';
  if (field === 'status') return STATUS_LABEL[String(value)] || String(value);
  if (field === 'severity') return severityLabel(value);
  if (field === 'resolution_type') return RESOLUTION_LABEL[String(value)] || String(value);
  if (field === 'source') return value === 'execution' ? '执行记录创建' : '手工创建';
  if (field === 'kind') return LINK_KIND_LABEL[String(value)] || String(value);
  if (USER_AUDIT_FIELDS.has(field)) {
    const user = users.find((item) => Number(item.id) === Number(value));
    return user?.display_name || user?.username || `已移除用户（ID: ${value}）`;
  }
  if (VERSION_AUDIT_FIELDS.has(field)) return versions.find((version) => Number(version.id) === Number(value))?.name || `已移除版本（ID: ${value}）`;
  if (field === 'snapshot.module_id') return modules.find((module) => Number(module.id) === Number(value))?.name || `已移除模块（ID: ${value}）`;
  if (field === 'duplicate_of_defect_id') return `缺陷 #${value}`;
  if (field === 'target_id') return `关联对象（ID: ${value}）`;
  if (field === 'snapshot.environment.os') return environmentLabel('os', value);
  if (field === 'snapshot.environment.browser') return environmentLabel('browser', value);
  if (field === 'snapshot.environment.device') return environmentLabel('device', value);
  if (Array.isArray(value)) return value.length ? value.map((item) => String(item)).join(field === 'snapshot.steps' ? '\n' : '、') : '未填写';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function auditChanges(event: any, users: Array<{ id: number; display_name?: string; username?: string }>, versions: Array<{ id: number; name: string }>) {
  const { snapshot: beforeSnapshotValue, ...before } = auditSnapshot(event.before);
  const { snapshot: afterSnapshotValue, ...after } = auditSnapshot(event.after);
  const beforeSnapshot = flattenAuditSnapshot(beforeSnapshotValue, 'snapshot');
  const afterSnapshot = flattenAuditSnapshot(afterSnapshotValue, 'snapshot');
  const fields = new Set([...Object.keys(before), ...Object.keys(after), ...Object.keys(beforeSnapshot), ...Object.keys(afterSnapshot)]);
  return [...fields]
    .filter((field) => !AUDIT_IGNORED_FIELDS.has(field))
    .map((field) => ({ field, before: field.startsWith('snapshot.') ? beforeSnapshot[field] : before[field], after: field.startsWith('snapshot.') ? afterSnapshot[field] : after[field] }))
    .filter((change) => !equalAuditValue(change.before, change.after));
}

function linkedValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '未填写';
  return Array.isArray(value) ? value.join('\n') : String(value);
}

function LinkedObjectContent({ item, caseDetail, loading }: { item: any; caseDetail: any; loading: boolean }) {
  if (item.kind === '用例') {
    if (loading) return <div className="defect-link-drawer-loading"><Spin /></div>;
    if (!caseDetail) return <Alert type="warning" showIcon message="用例详情暂不可用" />;
    const steps = Array.isArray(caseDetail.steps) ? caseDetail.steps : [];
    const history = Array.isArray(caseDetail.history) ? caseDetail.history.slice(0, 10) : [];
    return <div className="defect-link-drawer-content">
      <div className="defect-link-drawer-heading"><div><span className="muted">{caseDetail.external_id || `用例 #${caseDetail.id}`}</span><h2>{caseDetail.title}</h2></div><Space size={4}><Tag color={caseDetail.priority === 'P0' ? 'red' : caseDetail.priority === 'P1' ? 'orange' : 'blue'}>{caseDetail.priority || 'P2'}</Tag><Tag>{CASE_STATUS_MAP[caseDetail.status] || caseDetail.status || '未填写'}</Tag></Space></div>
      <Descriptions column={1} size="small" bordered items={[{ key: 'module', label: '所属模块', children: [caseDetail.module1_name, caseDetail.module2_name, caseDetail.module3_name].filter(Boolean).join(' / ') || '未分类' }, { key: 'type', label: '用例类型', children: CASE_TYPE_LABEL[caseDetail.type] || caseDetail.type || '未填写' }, { key: 'precondition', label: '前置条件', children: <span className="defect-link-pre">{linkedValue(caseDetail.precondition)}</span> }, { key: 'expected', label: '预期结果', children: <span className="defect-link-pre">{linkedValue(caseDetail.expected)}</span> }]} />
      <section className="defect-link-drawer-section"><h3>测试步骤</h3>{steps.length ? <ol>{steps.map((step: any, index: number) => <li key={index}>{typeof step === 'string' ? step : linkedValue(step?.action || step?.step || step?.description)}</li>)}</ol> : <span className="muted">未填写</span>}</section>
      <section className="defect-link-drawer-section"><h3>执行历史</h3>{history.length ? <List className="defect-link-history" dataSource={history} renderItem={(record: any) => <List.Item><div><div className="defect-link-history-head"><Space size={4}><Tag color={RESULT_MAP[record.result]?.color}>{RESULT_MAP[record.result]?.label || record.result}</Tag><span>{[record.version_name, record.round_name].filter(Boolean).join(' / ') || '未关联轮次'}</span></Space><span className="muted">{record.executed_at || '未填写'}</span></div><div className="defect-link-history-meta">执行人：{record.executor || '未填写'}</div>{(record.note || record.snapshot?.actual_result || record.snapshot?.actual) && <div className="defect-link-history-note">{record.note || record.snapshot?.actual_result || record.snapshot?.actual}</div>}</div></List.Item>} /> : <span className="muted">暂无执行记录</span>}</section>
    </div>;
  }
  if (item.kind === '执行记录') {
    const snapshot = item.snapshot || {};
    const environment = snapshot.environment || {};
    return <div className="defect-link-drawer-content">
      <div className="defect-link-drawer-heading"><div><span className="muted">执行记录 #{item.id}</span><h2>{item.case_title || '关联用例'}</h2></div><Tag color={item.result === 'passed' ? 'success' : item.result === 'failed' ? 'error' : 'default'}>{({ passed: '通过', failed: '失败', blocked: '阻塞', skipped: '跳过' } as Record<string, string>)[item.result] || item.result}</Tag></div>
      <Descriptions column={1} size="small" bordered items={[{ key: 'round', label: '版本 / 轮次', children: [item.version_name, item.round_name].filter(Boolean).join(' / ') || '未关联轮次' }, { key: 'executor', label: '执行人', children: item.executor || '未填写' }, { key: 'time', label: '执行时间', children: item.executed_at || '未填写' }, { key: 'note', label: '执行结论', children: <span className="defect-link-pre">{linkedValue(item.note)}</span> }, { key: 'actual', label: '实际结果', children: <span className="defect-link-pre">{linkedValue(snapshot.actual_result || snapshot.actual)}</span> }, { key: 'environment', label: '测试环境', children: [environment.os, environment.browser, environment.device, environment.build_version].filter(Boolean).join(' / ') || '未填写' }]} />
    </div>;
  }
  return <div className="defect-link-drawer-content">
    <div className="defect-link-drawer-heading"><div><span className="muted">{item.requirement_version || '需求文档'}</span><h2>{item.requirement_point_title || item.requirement_name}</h2></div><Space size={4}>{item.requirement_point_priority && <Tag color={item.requirement_point_priority === 'P0' ? 'red' : item.requirement_point_priority === 'P1' ? 'orange' : 'blue'}>{item.requirement_point_priority}</Tag>}{item.requirement_point_status && <Tag>{REQUIREMENT_STATUS_LABEL[item.requirement_point_status] || item.requirement_point_status}</Tag>}</Space></div>
    <Descriptions column={1} size="small" bordered items={[{ key: 'document', label: '需求文档', children: item.requirement_name || '未填写' }, { key: 'category', label: '分类', children: item.requirement_point_category || '未填写' }, { key: 'point', label: '需求点说明', children: <span className="defect-link-pre">{linkedValue(item.requirement_point_description)}</span> }, { key: 'description', label: '文档摘要', children: <span className="defect-link-pre">{linkedValue(item.requirement_description)}</span> }]} />
  </div>;
}

export default function DefectDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { project, user } = useStore();
  const { message } = AntApp.useApp();
  const [defect, setDefect] = useState<any>(null);
  const [sla, setSla] = useState<any>(null);
  const [meta, setMeta] = useState<any>({ users: [], versions: [], resolution_types: [] });
  const [loading, setLoading] = useState(true);
  const [transitionTarget, setTransitionTarget] = useState<any>(null);
  const [transitionLoading, setTransitionLoading] = useState(false);
  const [transitionForm] = Form.useForm();
  const [editForm] = Form.useForm();
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [duplicateRows, setDuplicateRows] = useState<any[]>([]);
  const [editing, setEditing] = useState(false);
  const [flowExpanded, setFlowExpanded] = useState(false);
  /** 问题描述默认折叠：标签行常显，正文按需展开；编辑态强制展开（标题/描述字段在这里）。 */
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  /** 右栏卡片折叠状态：key 缺失为展开；只隐藏 body，表单项保持挂载以免折叠时保存丢字段。 */
  const [railCollapsed, setRailCollapsed] = useState<Record<string, boolean>>({});
  const neighbors = useDefectNeighbors(id);
  const [linkedItem, setLinkedItem] = useState<any>(null);
  const [linkedCase, setLinkedCase] = useState<any>(null);
  const [linkedCaseLoading, setLinkedCaseLoading] = useState(false);
  const [regressionModalOpen, setRegressionModalOpen] = useState(false);
  const [regressionCases, setRegressionCases] = useState<Array<{ id: number; title: string; external_id: string | null }>>([]);
  const [regressionSelected, setRegressionSelected] = useState<Set<number>>(new Set());
  const [regressionLoading, setRegressionLoading] = useState(false);
  const [regressionSubmitting, setRegressionSubmitting] = useState(false);
  const [regressionRounds, setRegressionRounds] = useState<Array<{ id: number; name: string; status: string; created_at: string; case_count: number }>>([]);

  const load = async () => {
    if (!id) return;
    setLoading(true);
    try {
      const [detail, slaData] = await Promise.all([fetchDefectDetail(Number(id)), fetchDefectSla(Number(id))]);
      const normalized = { ...detail, description: normalizeProblemDescription(detail) };
      setDefect(normalized); setSla(slaData); editForm.setFieldsValue({ ...normalized, ...evidenceFormValues(normalized.snapshot), target_fix_date: normalized.target_fix_date || undefined, labels: (normalized.labels || []).join(',') }); setEditing(false);
      if (detail.project_id) { const list = await fetchDefectCandidates(detail.project_id); setDuplicateRows((list.rows || []).filter((row: any) => row.id !== detail.id && row.resolution_type !== 'duplicate')); }
    } catch { message.error('缺陷详情加载失败，请返回队列重试'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [id]);
  useEffect(() => { if (project) fetchDefectMeta(project.id).then((data) => setMeta(data)); }, [project?.id]);
  useEffect(() => {
    if (linkedItem?.kind !== '用例') { setLinkedCase(null); return; }
    let current = true;
    setLinkedCase(null);
    setLinkedCaseLoading(true);
    fetchCaseDetail(Number(linkedItem.id)).then((data) => { if (current) setLinkedCase(data); }).catch(() => { if (current) setLinkedCase(null); }).finally(() => { if (current) setLinkedCaseLoading(false); });
    return () => { current = false; };
  }, [linkedItem]);
  // 回归轮次列表：详情加载后拉一次，发起成功后由 openRegression 重拉
  useEffect(() => {
    if (!id) return;
    fetchDefectRegressionRounds(Number(id)).then((data) => setRegressionRounds(Array.isArray(data) ? data : [])).catch(() => setRegressionRounds([]));
  }, [id]);

  const openRegression = async () => {
    setRegressionModalOpen(true);
    setRegressionLoading(true);
    try {
      const data = await fetchDefectRegressionCases(Number(id));
      const cases = Array.isArray(data?.cases) ? data.cases : [];
      setRegressionCases(cases);
      setRegressionSelected(new Set(cases.map((item: any) => Number(item.id))));
    } catch (error: any) {
      message.error(errorText(error, '关联用例加载失败'));
      setRegressionCases([]);
    } finally { setRegressionLoading(false); }
  };
  const submitRegression = async () => {
    if (!regressionSelected.size) { message.warning('请至少勾选一条用例'); return; }
    setRegressionSubmitting(true);
    try {
      const data = await createDefectRegression(Number(id), [...regressionSelected]);
      setRegressionModalOpen(false);
      message.success(`回归轮次已创建（${data.case_count} 条用例）`);
      fetchDefectRegressionRounds(Number(id)).then((rounds) => setRegressionRounds(Array.isArray(rounds) ? rounds : [])).catch(() => undefined);
    } catch (error: any) {
      message.error(errorText(error, '发起回归验证失败'));
    } finally { setRegressionSubmitting(false); }
  };

  const userOptions = (meta.users || []).map((item: any) => ({ value: item.id, label: item.display_name || item.username }));
  const versionOptions = (meta.versions || []).map((item: any) => ({ value: item.id, label: item.name }));
  // 最新节点在前，避免长历史时翻屏找最新状态；派生查找直接顺序 find 即为最近一条。
  const flow = [...(defect?.flow || [])].reverse();
  // 当前节点归属的验证人：待验证节点验证人缺位（遗留/导入缺陷）时回落报告人，与服务端 transitionDefect 同口径
  const effectiveVerifier = defect?.status === 'pending_verification' ? (defect.verifier_user_id || defect.reporter_user_id) : defect?.verifier_user_id;
  const canClose = FAST_CLOSE_STATUSES.includes(defect?.status) || (defect?.status === 'pending_verification' && Number(effectiveVerifier) === Number(user?.id));

  const [savingEdit, setSavingEdit] = useState(false);
  const save = async (values: any) => {
    setSavingEdit(true);
    try {
      const payload = { ...values, snapshot: evidenceSnapshot(values, defect.snapshot), target_fix_date: values.target_fix_date?.format?.('YYYY-MM-DD') || values.target_fix_date || null, labels: values.labels?.split(/[，,]/).map((v: string) => v.trim()).filter(Boolean) };
      const data = await updateDefect(Number(id), payload); const normalized = { ...data, description: normalizeProblemDescription(data) }; setDefect(normalized); editForm.setFieldsValue({ ...normalized, ...evidenceFormValues(normalized.snapshot), target_fix_date: normalized.target_fix_date || undefined, labels: (normalized.labels || []).join(',') }); setEditing(false); message.success('修改已保存');
    } catch (error: any) {
      // 透传后端字段级原因（400 校验），不再一律说成权限问题
      message.error(errorText(error, '保存失败，请检查权限后重试'));
    } finally { setSavingEdit(false); }
  };
  const cancelEdit = () => {
    if (!defect) return;
    editForm.setFieldsValue({ ...defect, ...evidenceFormValues(defect.snapshot), target_fix_date: defect.target_fix_date || undefined, labels: (defect.labels || []).join(',') });
    setEditing(false);
  };
  const openTransition = (status: string) => {
    transitionForm.resetFields();
    transitionForm.setFieldsValue({ assignee_user_id: undefined, verifier_user_id: undefined });
    if (status === 'deferred') transitionForm.setFieldsValue({ assignee_user_id: defect?.assignee_user_id || undefined, target_fix_date: defect?.target_fix_date || undefined });
    // 验证人默认报告人（不能是解决者本人）：测试提缺陷 → 开发修复 → 报告人验证的主路径零指派
    if (status === 'resolved') {
      const reporterId = Number(defect?.reporter_user_id) || null;
      const resolverId = Number(defect?.resolver_user_id) || null;
      transitionForm.setFieldsValue({ verifier_user_id: reporterId && reporterId !== resolverId ? reporterId : undefined });
    }
    setTransitionTarget(status);
  };
  const transition = async () => {
    if (!transitionTarget) return;
    setTransitionLoading(true);
    try {
      const values = await transitionForm.validateFields();
      const current = editForm.getFieldsValue();
      // 非编辑态下计划修复日期只渲染文本、字段未注册，getFieldsValue 取不到：
      // 必须回落到已加载详情，否则流转载荷会显式带 null 把日期清空（数据丢失）。
      const mergedDate = values.target_fix_date || current.target_fix_date || defect?.target_fix_date;
      const data = await transitionDefect(Number(id), { status: transitionTarget, ...current, ...values, expected_updated_at: defect.updated_at, target_fix_date: mergedDate?.format?.('YYYY-MM-DD') || mergedDate || null, input: values });
      setDefect({ ...data, description: normalizeProblemDescription(data) }); setTransitionTarget(null); message.success(`已流转为${STATUS_LABEL[transitionTarget]}`);
    } catch { message.error('流转失败，已保留填写内容'); }
    finally { setTransitionLoading(false); }
  };
  const canManageAttachments = ['admin', 'member'].includes(user?.role || '') || Number(defect?.reporter_user_id) === Number(user?.id);
  // 回归入口：解决态/待验证态（缺陷已修复待回归验证），用例关联者在关联对象区可见
  const canRegression = ['resolved', 'pending_verification'].includes(defect?.status) && ['admin', 'member'].includes(user?.role || '');
  const uploadAttachment = async ({ file, onSuccess, onError }: any) => {
    try {
      const data = await uploadDefectAttachment(Number(id), file as File);
      setDefect({ ...data, description: normalizeProblemDescription(data) }); onSuccess?.(data); message.success('附件已上传');
    } catch (error: any) { onError?.(error); message.error(error?.message || '附件上传失败'); }
  };
  const removeAttachment = async (file: any) => {
    try {
      const data = await deleteDefectAttachment(Number(id), file.id);
      setDefect({ ...data, description: normalizeProblemDescription(data) }); message.success('附件已删除');
    } catch { message.error('附件删除失败'); }
  };
  // 节点归属与服务端 transitionDefect 同口径：resolved/pending_verification 节点归属验证人
  const nodeOwnerId = Number(defect?.current_node?.assignee_user_id || (['resolved', 'pending_verification'].includes(defect?.status) ? effectiveVerifier : defect?.assignee_user_id) || 0);
  const canAct = Number(user?.id) === nodeOwnerId || isSystemAdmin(user);
  const statusActions = canAct ? (meta.status_flow?.[defect?.status] || []).map((status: string) => ({ status, label: STATUS_ACTION_LABEL[status] || STATUS_LABEL[status] })) : [];

  const evidenceItems = ['precondition', 'test_data', 'steps', 'expected', 'actual', 'remark', 'executor', 'executed_at', 'version_name', 'round_name'];
  const evidenceLabels: Record<string, string> = { precondition: '前置条件', test_data: '测试数据', steps: '复现步骤', expected: '预期结果', actual: '实际结果', remark: '备注', executor: '执行人', executed_at: '执行时间', version_name: '发现版本', round_name: '执行轮次' };
  const evidenceFocusClass: Record<string, string> = { expected: 'defect-evidence-item-expected', actual: 'defect-evidence-item-actual' };
  const snapshotText = (value: unknown) => value === undefined || value === null || value === '' ? '未填写' : Array.isArray(value) ? value.join('\n') : String(value);
  const snapshotLines = (key: string, value: unknown) => {
    const text = snapshotText(value);
    return MULTILINE_EVIDENCE_KEYS.has(key) ? splitNumberedLines(text, { zentaoSubsegments: true }) : [text];
  };

  if (loading) return <PageFrame title="缺陷详情"><Card loading /></PageFrame>;
  if (!defect) return <PageFrame title="缺陷详情"><Card><Alert type="error" message="缺陷不存在或无权访问" /><Button onClick={() => navigate('/defects')}>返回缺陷队列</Button></Card></PageFrame>;

  const duplicateOptions = duplicateRows.map((row) => ({ value: row.id, label: `${row.defect_no} · ${row.title}` }));
  /** 扩展字段 key → 中文标签：优先取当前项目模板的字段定义，无定义时回退 key 本身。 */
  const customFieldLabel = (key: string) => {
    for (const template of meta.templates || []) {
      const hit = (template.custom_fields || []).find((field: any) => field.key === key);
      if (hit) return hit.label;
    }
    return key;
  };
  /** 编辑态动态字段定义：现有值涉及的 key 并上模板定义，保证旧值可见可改。 */
  const editingCustomFields = (() => {
    const definitions: Array<Record<string, any>> = [];
    const seen = new Set<string>();
    for (const template of meta.templates || []) {
      for (const field of template.custom_fields || []) {
        if (seen.has(field.key)) continue;
        seen.add(field.key);
        definitions.push(field);
      }
    }
    for (const key of Object.keys(defect?.custom_fields || {})) {
      if (!seen.has(key)) definitions.push({ key, label: key, type: 'text' });
    }
    return definitions;
  })();
  const mainFlowIndex = Math.max(0, MAIN_FLOW.indexOf(defect.status === 'deferred' ? 'acknowledged' : defect.status));
  const linkedItems = [...(defect.cases || []).map((item: any) => ({ ...item, kind: '用例', label: item.title, relation: item.relation_type })), ...(defect.executions || []).map((item: any) => ({ ...item, kind: '执行记录', label: item.case_title })), ...(defect.requirements || []).map((item: any) => ({ ...item, kind: '需求', label: item.requirement_point_title || item.requirement_name }))];
  const linkedPath = linkedItem?.kind === '用例' ? `/cases/${linkedItem.id}` : linkedItem?.kind === '执行记录' ? (linkedItem.round_id ? `/execute/${linkedItem.round_id}?case_id=${linkedItem.case_id}` : '/records') : `/requirements?requirement_id=${linkedItem?.requirement_id || ''}${linkedItem?.requirement_point_id ? `&point_id=${linkedItem.requirement_point_id}` : ''}`;
  const resolvedFlow = flow.find((item: any) => item.to_status === 'resolved' && item.input?.transition_note);
  const verificationFlow = flow.find((item: any) => ['pending_verification', 'closed'].includes(item.to_status) && (item.input?.transition_note || item.input?.verification_note));
  const fastCloseFlow = flow.find((item: any) => item.to_status === 'closed' && FAST_CLOSE_STATUSES.includes(item.from_status) && FAST_CLOSE_RESOLUTION_TYPES.includes(item.input?.resolution_type));
  const solutionItems = [
    { label: '修复说明', value: fastCloseFlow ? undefined : (resolvedFlow?.input?.transition_note || defect.snapshot?.fix_note) },
    { label: '判定依据', value: fastCloseFlow?.input?.transition_note },
    { label: '验证结果', value: fastCloseFlow ? undefined : (verificationFlow?.input?.verification_note || verificationFlow?.input?.transition_note || defect.verification_note || defect.snapshot?.verification_result) },
  ];
  /** 右栏卡片折叠：类名与按钮同源，避免每张卡各写一份状态判断。 */
  const summaryOpen = editing || summaryExpanded;
  const railCardClass = (key: string) => railCollapsed[key] ? 'is-collapsed' : undefined;
  const railToggle = (key: string, label: string) => <Button type="text" size="small" aria-label={`${railCollapsed[key] ? '展开' : '收起'}${label}`} title={railCollapsed[key] ? '展开' : '收起'} icon={railCollapsed[key] ? <DownOutlined /> : <UpOutlined />} onClick={() => setRailCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))} />;
  // 相邻导航提示区分「加载中 / 加载失败 / 已到边界」：失败不能伪装成已到边界，否则错误信息不可行动。
  const neighborTooltip = (direction: 'prev' | 'next') => {
    if (neighbors.status === 'loading') return '相邻缺陷加载中…';
    if (neighbors.status === 'failed') return '相邻缺陷加载失败，刷新页面重试';
    const target = neighbors[direction];
    if (target) return `${direction === 'prev' ? '上一条' : '下一条'}：${target.defect_no}`;
    return direction === 'prev' ? '已是队列第一条' : '已是队列最后一条';
  };

  return <PageFrame className="defect-detail-page" title={defect.defect_no} actions={<Space><Tooltip title="返回队列"><Button type="text" icon={<RollbackOutlined />} aria-label="返回队列" onClick={() => navigate('/defects')} /></Tooltip><Tooltip title={neighborTooltip('prev')}><span><Button type="text" icon={<LeftOutlined />} aria-label="上一个缺陷" disabled={!neighbors.prev} onClick={() => neighbors.prev && navigate(`/defects/${neighbors.prev.id}`)} /></span></Tooltip><Tooltip title={neighborTooltip('next')}><span><Button type="text" icon={<RightOutlined />} aria-label="下一个缺陷" disabled={!neighbors.next} onClick={() => neighbors.next && navigate(`/defects/${neighbors.next.id}`)} /></span></Tooltip><Tooltip title="评论"><Badge dot={(defect.comments || []).length > 0}><Button type="text" icon={<MessageOutlined />} aria-label="评论" onClick={() => setCommentsOpen(true)} /></Badge></Tooltip><Tooltip title="分享只读链接"><Button type="text" icon={<ShareAltOutlined />} aria-label="分享缺陷" onClick={() => setShareOpen(true)} /></Tooltip>{editing && <Button onClick={cancelEdit}>取消编辑</Button>}<Button type={editing ? 'primary' : 'default'} disabled={editing} icon={<EditOutlined />} onClick={() => { setEditing(true); document.getElementById('defect-edit-form')?.scrollIntoView({ behavior: 'smooth' }); }}>{editing ? '编辑中' : '编辑字段'}</Button></Space>}>
    <Breadcrumb items={[{ title: '缺陷管理', href: '/defects' }, { title: defect.defect_no }, { title: <span className="defect-breadcrumb-title" title={defect.title}>{defect.title}</span> }]} />
    <Form id="defect-edit-form" form={editForm} layout="vertical" onFinish={save} className="defect-detail-edit-form">
    <div className="defect-detail-layout">
      <main className="defect-detail-main">
        <Card className="defect-status-flow" title="状态流转规则" extra={<Button type="text" size="small" aria-label={flowExpanded ? '收起状态流转规则' : '展开状态流转规则'} title={flowExpanded ? '收起' : '展开'} icon={flowExpanded ? <UpOutlined /> : <DownOutlined />} onClick={() => setFlowExpanded((expanded) => !expanded)} />}>
          <div className="defect-flow-current"><Tag color={STATUS_COLOR[defect.status]}>{STATUS_LABEL[defect.status]}</Tag><span>当前节点</span>{!canAct && <span className="muted">负责人：{defect.current_node?.assignee_name || '未分配'}</span>}</div>
          {flowExpanded && <><Steps size="small" current={mainFlowIndex} status="process" items={MAIN_FLOW.map((status) => ({ title: STATUS_LABEL[status] }))} /><div className="defect-flow-rules">
            {FLOW_RULE_GROUPS.map((group) => (
              <div className="defect-flow-rule-group" key={group.title}>
                <div className="defect-flow-rule-group-title">{group.title}</div>
                {group.rules.map((rule, ruleIndex) => {
                  const isCurrent = rule.from.includes(defect.status);
                  return (
                    <div className={`defect-flow-rule${isCurrent ? ' is-current' : ''}`} key={`${group.title}-${ruleIndex}`}>
                      <div className="defect-flow-rule-path">
                        {isCurrent && <span className="defect-flow-rule-flag">当前可走</span>}
                        {rule.from.map((status, index) => (
                          <Fragment key={status}>
                            {index > 0 && <i className="defect-flow-rule-or">/</i>}
                            <Tag className="defect-flow-chip" color={STATUS_COLOR[status]}>{STATUS_LABEL[status] || status}</Tag>
                          </Fragment>
                        ))}
                        {rule.steps.map((node, index) => (
                          <Fragment key={`${node.label}-${index}`}>
                            {node.back
                              ? <RollbackOutlined className="defect-flow-rule-arrow" />
                              : <ArrowRightOutlined className="defect-flow-rule-arrow" />}
                            <Tag className="defect-flow-chip" color={node.status ? STATUS_COLOR[node.status] : undefined}>{node.label}</Tag>
                            {node.note && <span className="defect-flow-rule-note">{node.note}</span>}
                          </Fragment>
                        ))}
                      </div>
                      {rule.hint && <div className="defect-flow-rule-hint">{rule.hint}</div>}
                    </div>
                  );
                })}
              </div>
            ))}
          </div></>}
        </Card>
        <Card className={`defect-hero-card defect-summary-card${summaryOpen ? '' : ' is-collapsed'}`}>
          <div className="defect-summary-meta">
            <Space size={6} wrap><Tag color={STATUS_COLOR[defect.status]}>{STATUS_LABEL[defect.status]}</Tag><Tag color={normalizeSeverity(defect.severity) === 'critical' ? 'red' : normalizeSeverity(defect.severity) === 'high' ? 'orange' : 'blue'}>{severityLabel(defect.severity)}</Tag><Tag>{defect.priority}</Tag>{defect.due_state === 'overdue' && <Tag color="red">已逾期</Tag>}</Space>
            {!editing && (
              <Button type="text" size="small" icon={summaryExpanded ? <UpOutlined /> : <DownOutlined />} iconPosition="end" onClick={() => setSummaryExpanded((expanded) => !expanded)}>{summaryExpanded ? '收起问题描述' : '展开问题描述'}</Button>
            )}
          </div>
          {/* 标题已在页头/面包屑，概览卡只留「问题 / 实测 / 影响」；默认折叠，编辑态强制展开以承载标题与描述字段 */}
          {summaryOpen && (editing
            ? <><Form.Item name="title" rules={[{ required: true, message: '请输入标题' }]}><Input className="defect-inline-title" bordered={false} /></Form.Item><div className="defect-description-label">问题描述</div><Form.Item name="description" noStyle><Input.TextArea className="defect-description-editor" autoSize={{ minRows: 3, maxRows: 12 }} /></Form.Item></>
            : <div className="defect-detail-description">{defect.description ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{defect.description}</ReactMarkdown> : <span className="defect-description-empty">暂无描述</span>}</div>)}
        </Card>
        {editing && <Card className="defect-evidence-editor-card" title="编辑复现与证据"><StructuredEvidenceEditor modules={meta.modules || []} versions={meta.versions || []} projectName={defect.project_name} /></Card>}
        {editing && editingCustomFields.length > 0 && (
          <Card className="defect-evidence-editor-card" title="编辑扩展字段">
            <div className="defect-custom-fields-grid">
              {editingCustomFields.map((field: any) => (
                <Form.Item key={field.key} name={['custom_fields', field.key]} label={field.label} rules={field.required ? [{ required: true, message: `请填写${field.label}` }] : undefined}>
                  {field.type === 'select' ? <Select allowClear options={(field.options || []).map((option: string) => ({ value: option, label: option }))} />
                    : field.type === 'multiselect' ? <Select mode="multiple" allowClear options={(field.options || []).map((option: string) => ({ value: option, label: option }))} />
                      : field.type === 'number' ? <InputNumber style={{ width: '100%' }} />
                        : field.type === 'date' ? <Input type="date" />
                          : <Input />}
                </Form.Item>
              ))}
            </div>
          </Card>
        )}
<Tabs className="defect-detail-tabs" items={[{ key: 'evidence', label: '证据与复现', children: <WorkspaceSection><Descriptions column={2} bordered size="small">{evidenceItems.map((key) => <Descriptions.Item key={key} className={evidenceFocusClass[key]} label={evidenceLabels[key]} span={key === 'steps' || key === 'actual' || key === 'remark' ? 2 : 1}><span className="defect-evidence-text">{snapshotLines(key, defect.snapshot?.[key]).map((line, lineIndex) => <span className="defect-evidence-line" key={`${lineIndex}-${line.slice(0, 24)}`}>{line}</span>)}</span></Descriptions.Item>)}</Descriptions>{defect.snapshot?.environment && <div className="defect-environment"><div className="defect-environment-head">测试环境</div><Descriptions className="defect-environment-descriptions" column={2} bordered size="small">{[['os', '操作系统'], ['browser', '浏览器'], ['device', '设备'], ['build_version', '构建版本']].map(([key, label]) => <Descriptions.Item key={key} label={label}><span>{key === 'build_version' ? snapshotText(defect.snapshot.environment[key]) : environmentLabel(key as 'os' | 'browser' | 'device', defect.snapshot.environment[key])}</span></Descriptions.Item>)}</Descriptions></div>}</WorkspaceSection> }, { key: 'flow', label: `流程轨迹 (${flow.length})`, children: <WorkspaceSection><Timeline items={flow.map((item: any) => ({ color: item.completed_at ? 'green' : 'blue', children: <div><b>{STATUS_LABEL[item.from_status] || '开始'} → {STATUS_LABEL[item.to_status]}</b><div>指派给 {item.assigned_to_name || '未指派'} · 由 {item.assigned_by_name || '系统'} 指派</div><span className="muted">进入 {item.entered_at}{item.completed_at ? ` · 完成 ${item.completed_at}` : ' · 等待处理'}</span><FlowInput input={item.input} users={meta.users || []} versions={meta.versions || []} /></div> }))} /></WorkspaceSection> }, { key: 'activity', label: `活动 (${(defect.events || []).length})`, children: <WorkspaceSection><List className="defect-activity-list" dataSource={defect.events || []} locale={{ emptyText: '暂无活动' }} renderItem={(event: any) => { const changes = auditChanges(event, meta.users || [], meta.versions || []); return <List.Item><div><b>{event.user_name || '系统'}</b> · {EVENT_LABEL[event.action] || '变更记录'}<div className="muted">{event.created_at}</div>{changes.length > 0 && <div className="defect-activity-changes">{changes.map((change) => <div className="defect-activity-change" key={change.field}><span>{AUDIT_FIELD_LABEL[change.field] || '其他信息'}</span><div><small>原内容</small><pre>{formatAuditValue(change.field, change.before, meta.users || [], meta.versions || [], meta.modules || [])}</pre></div><div><small>变更后</small><pre>{formatAuditValue(change.field, change.after, meta.users || [], meta.versions || [], meta.modules || [])}</pre></div></div>)}</div>}</div></List.Item>; }} /></WorkspaceSection> }, { key: 'links', label: '关联对象', children: <WorkspaceSection className="defect-linked-objects"><List dataSource={linkedItems} renderItem={(item: any) => <List.Item><button type="button" className="defect-linked-object" onClick={() => setLinkedItem(item)}><Tag>{item.kind}</Tag>{item.kind === '用例' && CASE_RELATION_LABEL[item.relation]?.color && <Tag color={CASE_RELATION_LABEL[item.relation].color}>{CASE_RELATION_LABEL[item.relation].label}</Tag>}<span>{item.label || item.name}</span></button></List.Item>} locale={{ emptyText: '暂无关联对象' }} /></WorkspaceSection> }, { key: 'solution', label: '解决方案', children: <><WorkspaceSection><Descriptions className="defect-solution-descriptions" column={1} bordered size="small">{solutionItems.map((item) => <Descriptions.Item key={item.label} label={item.label}><span style={{ whiteSpace: 'pre-wrap' }}>{snapshotText(item.value)}</span></Descriptions.Item>)}</Descriptions></WorkspaceSection><WorkspaceSection title="处理时效"><div className="defect-sla-panel"><div className={sla?.overdue ? 'defect-sla-status is-danger' : 'defect-sla-status'}>{sla?.overdue ? '已逾期' : '按计划'}</div><div className="defect-sla-metrics">{[['首次响应', sla?.response_seconds == null ? '未响应' : `${Math.round(sla.response_seconds / 60)} 分钟`], ['解决耗时', sla?.resolution_seconds == null ? '处理中' : `${Math.round(sla.resolution_seconds / 3600)} 小时`], ['验证耗时', sla?.verification_seconds == null ? '待验证' : `${Math.round(sla.verification_seconds / 60)} 分钟`]].map(([label, value]) => <div className="defect-sla-metric" key={String(label)}><span>{label}</span><strong>{value}</strong></div>)}</div></div></WorkspaceSection></> }, { key: 'ai', label: 'AI 总结', children: <DefectAiSummary defectId={Number(id)} /> }, { key: 'quality', label: '质量检查', children: <DefectQualityCheck defectId={Number(id)} /> }, { key: 'attachments', label: `附件 (${(defect.attachments || []).length})`, children: <WorkspaceSection extra={canManageAttachments && <Upload showUploadList={false} customRequest={uploadAttachment} multiple><Button size="small" type="text" icon={<UploadOutlined />}>上传附件</Button></Upload>}><DefectAttachmentGallery attachments={defect.attachments || []} onDelete={canManageAttachments ? removeAttachment : undefined} /></WorkspaceSection> }]} />
      </main>
      <aside className="defect-detail-rail">
        <Card className="defect-action-card">
          <div className="defect-action-owner"><span className="defect-action-label">当前处理人</span><span className="defect-action-value">{defect.current_node?.assignee_name || (defect.status === 'closed' ? '无需处理' : '未分配')}</span></div>
          <div className="defect-action-buttons">
            {statusActions.map((item: any, index: number) => <Button key={item.status} type={index === 0 ? 'primary' : 'default'} block disabled={item.status === 'closed' && !canClose} onClick={() => openTransition(item.status)}>{item.label}</Button>)}
            {canRegression && <Button block onClick={() => void openRegression()}>发起回归验证</Button>}
            {!statusActions.length && !canRegression && <span className="defect-action-empty">当前没有可执行的流转</span>}
          </div>
        </Card>
        <Card className={railCardClass('info')} title="分类与时间" extra={railToggle('info', '分类与时间')}>
          <div className="defect-meta-list">
            {([
              ['所属项目', defect.project_name || '未设置'],
              ['所属模块', meta.modules?.find((item: any) => Number(item.id) === Number(defect.snapshot?.module_id))?.name || '未分类'],
              ['影响版本', defect.found_version_name || '未设置'],
              ['指派人', defect.assignee_name || '未分配'],
              ['报告人', defect.reporter_name || '未知'],
            ] as Array<[string, string]>).map(([label, value]) => <div className="defect-meta-row" key={label}><span>{label}</span><b>{value}</b></div>)}
            <div className="defect-meta-row is-quiet"><span>创建时间</span><b>{defect.created_at || '—'}</b></div>
            <div className="defect-meta-row is-quiet"><span>更新时间</span><b>{defect.updated_at || '—'}</b></div>
          </div>
        </Card>
        <Card className={railCardClass('plan')} title="责任与计划" extra={railToggle('plan', '责任与计划')}>
          <Form.Item name="priority" label="优先级"><Select disabled={!editing} options={['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }))} /></Form.Item>
          <Form.Item name="assignee_user_id" label="负责人"><Select disabled={!editing} allowClear showSearch optionFilterProp="label" placeholder="未分配" options={userOptions} /></Form.Item>
          <Form.Item name="verifier_user_id" label="验证人"><Select disabled={!editing} allowClear showSearch optionFilterProp="label" placeholder="未设置" options={userOptions} /></Form.Item>
          {/* 日期控件在只读态会渲染原生「年/月/日」占位，改成文本行；编辑态再挂载真实字段 */}
          <Form.Item label="计划修复日期">{editing ? <Form.Item name="target_fix_date" noStyle><Input type="date" /></Form.Item> : <span className="defect-readonly-value">{defect.target_fix_date || '未设置'}</span>}</Form.Item>
          <Form.Item name="resolution_type" label="解决类型"><Select disabled={!editing} allowClear placeholder="未设置" options={(meta.resolution_types || []).map((value: string) => ({ value, label: RESOLUTION_LABEL[value] || value }))} /></Form.Item>
          {editing && <Button type="primary" htmlType="submit" block loading={savingEdit}>保存修改</Button>}
        </Card>
        <Card className={railCardClass('regression')} title={`回归验证 (${regressionRounds.length})`} extra={railToggle('regression', '回归验证')}>
          {regressionRounds.length ? (
            <List size="small" dataSource={regressionRounds} renderItem={(item) => (
              <List.Item>
                <a onClick={() => window.open(`/execute/${item.id}`, '_blank')}>{item.name}</a>
                <span className="muted" style={{ fontSize: 12 }}>{item.case_count} 条 · {item.created_at?.slice(0, 10)}</span>
              </List.Item>
            )} />
          ) : <span className="muted">尚未发起回归验证</span>}
        </Card>
        {Object.keys(defect.custom_fields || {}).length > 0 && (
          <Card className={railCardClass('custom')} title="扩展字段" extra={railToggle('custom', '扩展字段')}>
            <Descriptions column={1} size="small">
              {Object.entries(defect.custom_fields as Record<string, unknown>).map(([key, value]) => (
                <Descriptions.Item key={key} label={customFieldLabel(key)}>
                  {Array.isArray(value) ? value.join('、') : String(value)}
                </Descriptions.Item>
              ))}
            </Descriptions>
          </Card>
        )}
      </aside>
    </div>
    </Form>
    <TransitionModal
      target={transitionTarget}
      form={transitionForm}
      userOptions={userOptions}
      versionOptions={versionOptions}
      duplicateOptions={duplicateOptions}
      resolutionTypes={meta.resolution_types || []}
      loading={transitionLoading}
      defectStatus={defect.status}
      currentNodeAssigneeId={Number(defect.current_node?.assignee_user_id || 0)}
      currentUserId={Number(user?.id || 0)}
      isAdmin={isSystemAdmin(user)}
      onCancel={() => setTransitionTarget(null)}
      onOk={() => void transition()}
    />
    <Drawer className="defect-linked-drawer" title={linkedItem ? `${linkedItem.kind}详情` : '关联详情'} open={!!linkedItem} onClose={() => setLinkedItem(null)} width={680} destroyOnHidden extra={linkedItem && <Tooltip title="在独立页面打开"><Button type="text" aria-label="在独立页面打开" icon={<ExportOutlined />} onClick={() => { setLinkedItem(null); navigate(linkedPath); }} /></Tooltip>}>
      {linkedItem && <LinkedObjectContent item={linkedItem} caseDetail={linkedCase} loading={linkedCaseLoading} />}
    </Drawer>
    <Modal title="发起回归验证" open={regressionModalOpen} onCancel={() => setRegressionModalOpen(false)} onOk={() => void submitRegression()} okButtonProps={{ loading: regressionSubmitting, disabled: !regressionSelected.size }} okText="创建回归轮次">
      <Alert type="info" showIcon style={{ marginBottom: 12 }} message="把关联用例固化成一个回归轮次（不计入版本用例集），执行完成后在执行页回填结果。" />
      {regressionLoading ? <div style={{ padding: '24px 0', textAlign: 'center' }}><Spin /></div> : regressionCases.length ? (
        <div style={{ maxHeight: 360, overflow: 'auto' }}>
          {regressionCases.map((item) => (
            <label key={item.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 0' }}>
              <input
                type="checkbox"
                checked={regressionSelected.has(item.id)}
                onChange={(event) => {
                  const next = new Set(regressionSelected);
                  if (event.target.checked) next.add(item.id); else next.delete(item.id);
                  setRegressionSelected(next);
                }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div><strong>{item.title}</strong> {item.external_id && <span className="muted">{item.external_id}</span>}</div>
              </div>
            </label>
          ))}
        </div>
      ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有可回归的关联用例（须为生效状态且关联本缺陷）" />}
    </Modal>
    <DefectCommentsDrawer defectId={Number(id)} defectNo={defect.defect_no} open={commentsOpen} onClose={() => setCommentsOpen(false)} onUpdated={(detail) => setDefect({ ...detail, description: normalizeProblemDescription(detail) })} />
    <DefectShareModal defectId={Number(id)} open={shareOpen} onClose={() => setShareOpen(false)} />
  </PageFrame>;
}
