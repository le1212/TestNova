/** 报告中心内容区：报告清单、按版本/轮次自动生成、在线阅读（目录导航）、编辑维护与导出。作为「质量报告」页的页签内容使用。 */
import {
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState } from 'react';
import {
  App as AntApp,
  Button,
  Drawer,
  Dropdown,
  Empty,
  Input,
  Select,
  Space,
  Tag,
} from 'antd';
import { ReportCreateModal, ReportGenerateModal } from './ReportFormModals';
import ReportListTable, { type ReportRow } from './ReportListTable';
import {
  DownloadOutlined,
  EditOutlined,
  PlusOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { downloadServerFile, triggerDownload } from '../../../shared/api/client';
import { useStore } from '../../../entities/session';
import { createReport, deleteReport, generateReport, getReport, listReports, updateReport } from '../../../entities/report';
import { generateVersionStatsReport } from '../../../entities/stats';
import { getVersionDetail, listVersions } from '../../../entities/version';
import { MetricStrip, Metric, openDangerConfirm } from '../../../shared/ui';

interface RoundOption { id: number; name: string }

const BLANK_TEMPLATE = `# 测试报告

## 概述

## 测试结论

## 风险与建议
`;

/** 解析 Markdown 二/三级标题作为目录（跳过代码块），与渲染后的 h2/h3 DOM 顺序一一对应。 */
function parseOutline(content: string) {
  const items: { level: 2 | 3; text: string }[] = [];
  let inCode = false;
  for (const line of content.split('\n')) {
    if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const matched = /^(#{2,3})\s+(.+?)\s*$/.exec(line);
    if (matched) items.push({ level: matched[1].length as 2 | 3, text: matched[2].replace(/[*`#]/g, '').trim() });
  }
  return items;
}

const safeFilename = (name: string) => name.replace(/[\\/:*?"<>|]/g, '_');
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 页签壳下发的动作请求（seq 变化即触发）；kind 对应「生成报告/新建报告」两个入口。 */
export interface ReportsActionRequest { kind: 'generate' | 'create'; seq: number }

export default function ReportWorkspace({ actionRequest }: { actionRequest?: ReportsActionRequest | null }) {
  const { project } = useStore();
  const { message, modal } = AntApp.useApp();

  const [reports, setReports] = useState<ReportRow[]>([]);
  const [versions, setVersions] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [filterVersion, setFilterVersion] = useState<number | null>(null);
  const [keyword, setKeyword] = useState('');

  const [current, setCurrent] = useState<ReportRow | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [activeToc, setActiveToc] = useState(0);
  const [exportingKey, setExportingKey] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editForm, setEditForm] = useState({ name: '', summary: '', version_id: null as number | null, round_id: null as number | null, content: '' });
  const [editRounds, setEditRounds] = useState<RoundOption[]>([]);

  const [genOpen, setGenOpen] = useState(false);
  const [genVersionId, setGenVersionId] = useState<number | null>(null);
  const [genRoundId, setGenRoundId] = useState(-1); // -1 表示汇总全部轮次
  const [genRounds, setGenRounds] = useState<RoundOption[]>([]);
  const [genAi, setGenAi] = useState(true);
  const [genSubmitting, setGenSubmitting] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ name: '', summary: '', version_id: null as number | null, round_id: null as number | null, content: BLANK_TEMPLATE });
  const [createRounds, setCreateRounds] = useState<RoundOption[]>([]);
  const [createSubmitting, setCreateSubmitting] = useState(false);

  const reportsTableRef = useRef<HTMLDivElement>(null);
  const [reportsScrollY, setReportsScrollY] = useState(360);

  // 报告表体高度跟随视口，短列表时分页仍贴底（与用例库同一模式）
  useLayoutEffect(() => {
    const card = reportsTableRef.current;
    if (!card) return;
    const update = () => {
      const next = Math.max(200, Math.floor(card.clientHeight - 92));
      setReportsScrollY((value) => (value === next ? value : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(card);
    return () => observer.disconnect();
  }, []);

  const loadReports = async () => {
    if (!project) return;
    setLoading(true);
    try {
      const { data } = await listReports(project.id);
      setReports(data);
    } finally {
      setLoading(false);
    }
  };

  const loadRounds = async (versionId: number): Promise<RoundOption[]> => {
    const { data } = await getVersionDetail(versionId);
    return data.rounds || [];
  };

  useEffect(() => {
    if (!project) return;
    void loadReports();
    listVersions(project.id).then(({ data }) => setVersions(data));
  }, [project?.id]);

  const metrics = useMemo(() => {
    const monthPrefix = new Date().toLocaleString('sv-SE').slice(0, 7);
    return {
      total: reports.length,
      versionCount: new Set(reports.map((r) => r.version_id).filter(Boolean)).size,
      monthly: reports.filter((r) => (r.created_at || '').slice(0, 7) === monthPrefix).length,
      latest: reports[0],
    };
  }, [reports]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return reports.filter((r) => {
      if (filterVersion && r.version_id !== filterVersion) return false;
      if (!kw) return true;
      return `${r.name} ${r.summary || ''}`.toLowerCase().includes(kw);
    });
  }, [reports, filterVersion, keyword]);

  const outline = useMemo(() => parseOutline(current?.content || ''), [current?.content]);

  useEffect(() => { setActiveToc(0); }, [current?.id]);

  // 正文滚动时高亮当前章节：观察视口顶部区域的标题，无逐帧几何读取
  useEffect(() => {
    if (!current || editing) return;
    const container = contentRef.current;
    if (!container) return;
    const headings = Array.from(container.querySelectorAll<HTMLElement>('h2, h3'));
    if (!headings.length) return;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting);
      if (!visible.length) return;
      const topmost = visible.sort((a, b) => (a.target as HTMLElement).offsetTop - (b.target as HTMLElement).offsetTop)[0].target;
      const index = headings.indexOf(topmost as HTMLElement);
      if (index >= 0) setActiveToc(index);
    }, { root: container, rootMargin: '0% 0px -78% 0px' });
    headings.forEach((heading) => observer.observe(heading));
    return () => observer.disconnect();
  }, [current?.id, current?.content, editing]);

  const openReport = async (id: number): Promise<ReportRow> => {
    const { data } = await getReport(id);
    setCurrent(data);
    setEditing(false);
    return data;
  };

  const scrollToHeading = (index: number) => {
    const container = contentRef.current;
    if (!container) return;
    const heading = container.querySelectorAll<HTMLElement>('h2, h3')[index];
    if (heading) container.scrollTo({ top: Math.max(0, heading.offsetTop - 16), behavior: 'smooth' });
    setActiveToc(index);
  };

  const exportMarkdown = async (row: ReportRow) => {
    const report = row.content ? row : (await getReport(row.id)).data;
    triggerDownload(new Blob([report.content || ''], { type: 'text/markdown;charset=utf-8' }), `${safeFilename(report.name)}.md`);
  };

  // Word 验收报告由服务端按正式模板生成（含 AI 叙事），走通用导出文件下载
  const exportWord = async (versionId: number, key: string) => {
    setExportingKey(key);
    try {
      // AI 叙事 + WPS 烘焙目录，服务端预算 90-120s
      const { data } = await generateVersionStatsReport(versionId, 'docx', { ai: true });
      const blob = await downloadServerFile(data.file);
      triggerDownload(blob, data.file);
    } finally {
      setExportingKey(null);
    }
  };

  const exportHtml = () => {
    const body = contentRef.current?.querySelector('.report-markdown')?.innerHTML;
    if (!body || !current) return;
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(current.name)}</title>
<style>
  body { font-family: -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; color: #253143; margin: 0; }
  .wrap { max-width: 880px; margin: 0 auto; padding: 40px 32px 64px; }
  h1 { font-size: 24px; border-bottom: 2px solid #dce3ec; padding-bottom: 10px; }
  h2 { font-size: 19px; border-bottom: 1px solid #dce3ec; padding-bottom: 8px; margin-top: 32px; }
  h3 { font-size: 16px; margin-top: 24px; }
  p { line-height: 1.75; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13px; }
  th { background: #f6f8fa; text-align: left; }
  th, td { border: 1px solid #dce3ec; padding: 7px 12px; vertical-align: top; }
  tr:nth-child(2n) td { background: #fafbfc; }
  blockquote { margin: 12px 0; padding: 8px 16px; border-left: 3px solid #dce3ec; background: #f6f8fa; color: #5f6d7e; }
  code { background: #f0f1f4; border-radius: 4px; padding: 1px 5px; font-size: 12.5px; }
  ul, ol { padding-left: 24px; line-height: 1.75; }
  hr { border: none; border-top: 1px solid #dce3ec; margin: 28px 0; }
  @media print { .wrap { padding: 0; } }
</style>
</head>
<body><div class="wrap">${body}</div></body>
</html>`;
    triggerDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), `${safeFilename(current.name)}.html`);
  };

  const startEdit = async (report: ReportRow) => {
    setEditForm({
      name: report.name,
      summary: report.summary || '',
      version_id: report.version_id,
      round_id: report.round_id,
      content: report.content || '',
    });
    setEditing(true);
    setEditRounds(report.version_id ? await loadRounds(report.version_id) : []);
  };

  const saveEdit = async () => {
    if (!current) return;
    if (!editForm.name.trim() || !editForm.content.trim()) {
      message.warning('报告名称和内容不能为空');
      return;
    }
    setSaving(true);
    try {
      await updateReport(current.id, editForm);
      message.success('报告已保存');
      setEditing(false);
      await loadReports();
      await openReport(current.id);
    } finally {
      setSaving(false);
    }
  };

  const removeReport = (row: ReportRow) => {
    openDangerConfirm(modal, {
      title: '删除测试报告',
      description: `确定删除报告「${row.name}」吗？删除后不可恢复。`,
      onConfirm: async () => {
        await deleteReport(row.id);
        message.success('报告已删除');
        if (current?.id === row.id) {
          setCurrent(null);
          setEditing(false);
        }
        await loadReports();
      },
    });
  };

  const openGenerate = () => {
    setGenVersionId(null);
    setGenRoundId(-1);
    setGenRounds([]);
    setGenOpen(true);
  };

  const onGenVersionChange = async (versionId: number) => {
    setGenVersionId(versionId);
    setGenRoundId(-1);
    setGenRounds(versionId ? await loadRounds(versionId) : []);
  };

  const existingReport = useMemo(() => {
    if (!genVersionId) return null;
    return reports.find((r) => r.version_id === genVersionId
      && (genRoundId === -1 ? r.round_id == null : r.round_id === genRoundId)) || null;
  }, [reports, genVersionId, genRoundId]);

  const submitGenerate = async () => {
    if (!project || !genVersionId) return;
    setGenSubmitting(true);
    try {
      // 报告生成含 AI 叙事（90-120s 预算），必须放宽默认 30s
      const { data } = await generateReport({
        project_id: project.id,
        version_id: genVersionId,
        round_id: genRoundId === -1 ? undefined : genRoundId,
        ai: genAi,
      });
      const suffix = genAi ? (data.ai_applied ? '（含 AI 智能分析）' : '（AI 分析暂不可用，已按统计模板生成）') : '';
      message.success(`${data.updated ? '已更新报告内容' : '报告已生成'}${suffix}`);
      setGenOpen(false);
      await loadReports();
      await openReport(data.id);
    } finally {
      setGenSubmitting(false);
    }
  };

  const openCreate = () => {
    setCreateForm({ name: '', summary: '', version_id: null, round_id: null, content: BLANK_TEMPLATE });
    setCreateRounds([]);
    setCreateOpen(true);
  };

  // 页签壳常驻按钮 → 弹窗（seq 防同刻重复触发）
  const lastHandledSeq = useRef(0);
  useEffect(() => {
    if (!actionRequest || actionRequest.seq === lastHandledSeq.current) return;
    lastHandledSeq.current = actionRequest.seq;
    if (actionRequest.kind === 'generate') openGenerate();
    else openCreate();
  }, [actionRequest]);

  const onCreateVersionChange = async (versionId: number | undefined) => {
    setCreateForm((form) => ({ ...form, version_id: versionId ?? null, round_id: null }));
    setCreateRounds(versionId ? await loadRounds(versionId) : []);
  };

  const submitCreate = async () => {
    if (!project) return;
    if (!createForm.name.trim() || !createForm.content.trim()) {
      message.warning('报告名称和内容不能为空');
      return;
    }
    setCreateSubmitting(true);
    try {
      const { data } = await createReport({ project_id: project.id, ...createForm });
      message.success('报告已创建');
      setCreateOpen(false);
      await loadReports();
      await openReport(data.id);
    } finally {
      setCreateSubmitting(false);
    }
  };

  const versionOptions = versions.map((v) => ({ value: v.id as number, label: v.name as string }));
  const emptyText = reports.length === 0 ? (
    <Empty description="暂无测试报告，可按版本一键生成或手动新建" style={{ padding: 56 }}>
      <Space>
        <Button type="primary" icon={<ThunderboltOutlined />} onClick={openGenerate}>生成报告</Button>
        <Button icon={<PlusOutlined />} onClick={openCreate}>新建报告</Button>
      </Space>
    </Empty>
  ) : (
    <Empty description="没有符合筛选条件的报告" style={{ padding: 56 }} />
  );

  const editPanel = (
    <div className="report-edit-form">
      <Input
        value={editForm.name}
        maxLength={120}
        placeholder="报告名称"
        onChange={(event) => setEditForm({ ...editForm, name: event.target.value })}
      />
      <div className="report-edit-row">
        <Select
          allowClear
          placeholder="关联版本"
          style={{ width: 210 }}
          value={editForm.version_id}
          onChange={async (value) => {
            setEditForm((form) => ({ ...form, version_id: value ?? null, round_id: null }));
            setEditRounds(value ? await loadRounds(value) : []);
          }}
          options={versionOptions}
        />
        <Select
          allowClear
          placeholder="关联轮次"
          style={{ width: 200 }}
          value={editForm.round_id}
          disabled={!editForm.version_id}
          onChange={(value) => setEditForm({ ...editForm, round_id: value ?? null })}
          options={editRounds.map((r) => ({ value: r.id, label: r.name }))}
        />
        <Input
          value={editForm.summary}
          maxLength={120}
          placeholder="摘要（列表页展示）"
          style={{ flex: 1, minWidth: 200 }}
          onChange={(event) => setEditForm({ ...editForm, summary: event.target.value })}
        />
      </div>
      <Input.TextArea
        value={editForm.content}
        placeholder="报告内容（支持 Markdown）"
        autoSize={{ minRows: 16, maxRows: 30 }}
        onChange={(event) => setEditForm({ ...editForm, content: event.target.value })}
      />
    </div>
  );

  const viewerPanel = current && (
    <>
      <div className="report-meta-row">
        {current.version_name && <Tag color="blue">版本 · {current.version_name}</Tag>}
        {current.round_name && <Tag color="cyan">轮次 · {current.round_name}</Tag>}
        <span className="muted">创建人：{current.created_by || 'AI Agent'}</span>
        <span className="muted">更新于：{(current.updated_at || '').slice(0, 16)}</span>
      </div>
      <div className="report-viewer">
        {outline.length > 0 && (
          <aside className="report-toc">
            <div className="report-toc-title">目录</div>
            {outline.map((item, index) => (
              <button
                key={`${item.level}-${index}`}
                type="button"
                className={`report-toc-item${item.level === 3 ? ' is-sub' : ''}${index === activeToc ? ' is-active' : ''}`}
                onClick={() => scrollToHeading(index)}
              >
                {item.text}
              </button>
            ))}
          </aside>
        )}
        <div className="report-content" ref={contentRef}>
          <div className="markdown-body report-markdown">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{current.content || ''}</ReactMarkdown>
          </div>
        </div>
      </div>
    </>
  );

  return (
    <div className="reports-page">
      {reports.length > 0 && (
        <MetricStrip>
          <Metric label="报告总数" value={metrics.total} tone="accent" />
          <Metric label="覆盖版本" value={metrics.versionCount} />
          <Metric label="本月新增" value={metrics.monthly} />
          <Metric
            label="最近更新"
            value={metrics.latest ? (metrics.latest.updated_at || '').slice(0, 10) : '—'}
            hint={metrics.latest ? (metrics.latest.created_by || 'AI Agent') : undefined}
          />
        </MetricStrip>
      )}

      <ReportListTable
        rows={filtered}
        loading={loading}
        emptyText={emptyText}
        scrollY={reportsScrollY}
        versionOptions={versionOptions}
        filterVersion={filterVersion}
        onFilterVersionChange={setFilterVersion}
        keyword={keyword}
        onKeywordChange={setKeyword}
        tableRef={reportsTableRef}
        exportingKey={exportingKey}
        onOpen={(id) => void openReport(id)}
        onEdit={(row) => void openReport(row.id).then(startEdit)}
        onRemove={removeReport}
        onExportWord={(versionId, key) => void exportWord(versionId, key)}
        onExportMarkdown={(row) => void exportMarkdown(row)}
      />

      <Drawer
        className="report-detail-drawer"
        title={editing ? '编辑报告' : (current?.name || '测试报告')}
        open={!!current}
        onClose={() => { setCurrent(null); setEditing(false); }}
        width="min(1080px, 94vw)"
        destroyOnHidden
        extra={editing ? (
          <Space>
            <Button onClick={() => setEditing(false)}>取消</Button>
            <Button type="primary" loading={saving} onClick={() => void saveEdit()}>保存</Button>
          </Space>
        ) : (
          <Space>
            <Dropdown menu={{
              items: [
                { key: 'docx', label: 'Word 验收报告', disabled: !current?.version_id },
                { key: 'md', label: '导出 Markdown' },
                { key: 'html', label: '导出 HTML（可打印）' },
              ],
              onClick: ({ key }) => {
                if (!current) return;
                if (key === 'docx' && current.version_id) void exportWord(current.version_id, 'drawer');
                else if (key === 'md') void exportMarkdown(current);
                else exportHtml();
              },
            }}>
              <Button icon={<DownloadOutlined />} loading={exportingKey === 'drawer'}>导出</Button>
            </Dropdown>
            <Button icon={<EditOutlined />} onClick={() => current && void startEdit(current)}>编辑</Button>
          </Space>
        )}
      >
        {current && (editing ? editPanel : viewerPanel)}
      </Drawer>

      <ReportGenerateModal
        open={genOpen}
        submitting={genSubmitting}
        versionId={genVersionId}
        roundId={genRoundId}
        rounds={genRounds}
        ai={genAi}
        existingName={existingReport?.name || null}
        versionOptions={versionOptions}
        onVersionChange={(value) => { if (value != null) void onGenVersionChange(value); }}
        onRoundChange={setGenRoundId}
        onAiChange={setGenAi}
        onCancel={() => setGenOpen(false)}
        onOk={() => void submitGenerate()}
      />

      <ReportCreateModal
        open={createOpen}
        submitting={createSubmitting}
        form={createForm}
        versionOptions={versionOptions}
        rounds={createRounds}
        onFormChange={(patch) => setCreateForm({ ...createForm, ...patch })}
        onVersionChange={(value) => void onCreateVersionChange(value ?? undefined)}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void submitCreate()}
      />
    </div>
  );
}
