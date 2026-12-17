/** 覆盖治理抽屉（P0）：覆盖率总览、存量用例归属建议（预览/应用）、零覆盖点 AI 补齐入口。 */
import { useState } from 'react';
import { Alert, App as AntApp, Button, Drawer, Empty, Modal, Space, Spin, Table, Tag, Tooltip } from 'antd';
import { ExperimentOutlined, LinkOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  applyCoverageLinks,
  generateCoverageCases,
  importGeneratedCoverageCases,
  previewCoverageLinks,
  readCoverageSummary,
  readUncoveredPoints,
} from '../api/coverageGovernor';
import type {
  CoverageGeneratedPayload,
  CoverageGovernorSummary,
  CoverageLinkSuggestion,
} from '../model/types';

export default function CoverageGovernor({ projectId, open, onClose, onChanged }: {
  projectId: number | null;
  open: boolean;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { message } = AntApp.useApp();
  const [summary, setSummary] = useState<CoverageGovernorSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [preview, setPreview] = useState<{ suggestions: CoverageLinkSuggestion[]; elapsed_ms: number } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [selectedRows, setSelectedRows] = useState<React.Key[]>([]);
  const [applying, setApplying] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [pendingGenerate, setPendingGenerate] = useState<CoverageGeneratedPayload | null>(null);

  const reload = async () => {
    if (!projectId) return;
    setSummaryLoading(true);
    try {
      const { data } = await readCoverageSummary(projectId);
      setSummary(data);
    } catch {
      // 全局拦截器已提示
    } finally {
      setSummaryLoading(false);
    }
  };

  const runPreview = async () => {
    if (!projectId) return;
    setPreviewLoading(true);
    try {
      const { data } = await previewCoverageLinks(projectId);
      setPreview({ suggestions: data.suggestions || [], elapsed_ms: Number(data.elapsed_ms || 0) });
      setSelectedRows((data.suggestions || []).filter((item: CoverageLinkSuggestion) => item.similarity >= 0.6).map((item: CoverageLinkSuggestion) => item.case_id));
    } catch {
      // 全局拦截器已提示
    } finally {
      setPreviewLoading(false);
    }
  };

  const applyLinks = async () => {
    if (!projectId || !preview) return;
    const links = preview.suggestions
      .filter((item) => selectedRows.includes(item.case_id))
      .map((item) => ({ case_id: item.case_id, point_id: item.point_id }));
    if (!links.length) {
      message.warning('请先勾选要应用的归属建议');
      return;
    }
    setApplying(true);
    try {
      const { data } = await applyCoverageLinks(projectId, links);
      message.success(`已归属 ${data.updated} 条用例${data.skipped ? `，跳过 ${data.skipped} 条已挂接` : ''}`);
      setPreview(null);
      setSelectedRows([]);
      await reload();
      onChanged?.();
    } catch {
      // 全局拦截器已提示
    } finally {
      setApplying(false);
    }
  };

  const generateForUncovered = async () => {
    if (!projectId) return;
    setGenerating(true);
    try {
      const { data: uncovered } = await readUncoveredPoints(projectId);
      const pointIds: number[] = (uncovered.rows || []).map((row: any) => Number(row.point_id));
      if (!pointIds.length) {
        message.info('没有零覆盖需求点');
        return;
      }
      // 一次最多 50 个需求点同步生成用例，远超默认 30s
      const { data } = await generateCoverageCases(projectId, pointIds);
      setPendingGenerate(data);
    } catch {
      // 全局拦截器已提示
    } finally {
      setGenerating(false);
    }
  };

  const commitGenerated = async () => {
    if (!projectId || !pendingGenerate) return;
    try {
      const { data } = await importGeneratedCoverageCases(projectId, pendingGenerate.cases);
      message.success(`已落库 ${data.inserted} 条用例（需求点已挂接）`);
      setPendingGenerate(null);
      setPreview(null);
      setSelectedRows([]);
      await reload();
      onChanged?.();
    } catch {
      // 全局拦截器已提示
    }
  };

  return (
    <Drawer open={open} onClose={onClose} width={920} title="覆盖治理" destroyOnClose>
      {summaryLoading ? (
        <div className="regression-drawer-state"><Spin /></div>
      ) : summary ? (
        <>
          <div className="regression-detail-meta">
            <div className="regression-detail-meta-item"><label>需求点总数</label><div>{summary.total_points}</div></div>
            <div className="regression-detail-meta-item"><label>点级已覆盖</label><div>{summary.covered_points}（{summary.coverage_rate}%）</div></div>
            <div className="regression-detail-meta-item"><label>链路覆盖</label><div>{summary.link_covered_points}</div></div>
            <div className="regression-detail-meta-item"><label>零覆盖点</label><div style={{ color: summary.uncovered_points ? '#b45309' : undefined }}>{summary.uncovered_points}</div></div>
            <div className="regression-detail-meta-item"><label>未挂接用例</label><div>{summary.unlinked_cases}</div></div>
          </div>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            message="覆盖口径"
            description="点级覆盖只认专项用例，E2E 链路覆盖单列、不替代点级用例。"
          />
          <div className="regression-detail-toolbar">
            <Space wrap>
              <Button icon={<ReloadOutlined />} onClick={() => void reload()}>刷新总览</Button>
              <Tooltip title="把未挂接用例匹配到语义相近的零覆盖需求点（词面相似度预览，人工确认后应用，不调用模型）">
                <Button type="primary" icon={<LinkOutlined />} loading={previewLoading} onClick={() => void runPreview()}>预览存量归属</Button>
              </Tooltip>
              <Tooltip title="为零覆盖需求点批量生成新用例（每次最多 30 个点）">
                <Button icon={<ExperimentOutlined />} loading={generating} onClick={() => void generateForUncovered()}>AI 补齐零覆盖点</Button>
              </Tooltip>
            </Space>
            {preview && <span className="regression-muted">本次预览 {preview.elapsed_ms}ms · 已选 {selectedRows.length} 条（默认勾选相似度 ≥ 0.6）</span>}
          </div>
          {preview && (
            preview.suggestions.length ? (
              <>
                <Table
                  rowKey="case_id"
                  size="small"
                  dataSource={preview.suggestions}
                  pagination={preview.suggestions.length > 12 ? { pageSize: 12, showSizeChanger: false, showTotal: (total) => `共 ${total} 条` } : false}
                  rowSelection={{ selectedRowKeys: selectedRows, onChange: (keys) => setSelectedRows(keys) }}
                  columns={[
                    {
                      title: '用例', width: 300,
                      render: (_: any, row: CoverageLinkSuggestion) => (
                        <div className="regression-repo-cell">
                          <strong>{row.title}</strong>
                          <span className="regression-muted">{row.external_id || `#${row.case_id}`}{row.module_name ? ` · ${row.module_name}` : ''}</span>
                        </div>
                      ),
                    },
                    {
                      title: '建议归属需求点', width: 280,
                      render: (_: any, row: CoverageLinkSuggestion) => (
                        <div className="regression-repo-cell">
                          <strong>{row.point_title}</strong>
                          <span className="regression-muted">{row.requirement_name}</span>
                        </div>
                      ),
                    },
                    {
                      title: '相似度', dataIndex: 'similarity', width: 90,
                      render: (value: number) => <Tag color={value >= 0.6 ? 'green' : value >= 0.5 ? 'gold' : 'default'}>{value.toFixed(2)}</Tag>,
                    },
                  ]}
                />
                <div className="regression-detail-footer">
                  <span className="regression-muted">应用后可撤销吗？不能——归属是普通字段更新，可在用例编辑页手工改回。</span>
                  <Space>
                    <Button onClick={() => setPreview(null)}>取消</Button>
                    <Button type="primary" icon={<LinkOutlined />} loading={applying} disabled={!selectedRows.length} onClick={() => void applyLinks()}>应用选中归属</Button>
                  </Space>
                </div>
              </>
            ) : (
              <Empty description="没有可归属的存量用例（或全部低于相似度阈值）。可用「AI 补齐零覆盖点」生成新用例。" style={{ padding: '24px 0' }} />
            )
          )}
        </>
      ) : (
        <Empty description="加载失败，请关闭后重试" />
      )}

      <Modal
        open={Boolean(pendingGenerate)}
        title="AI 生成结果确认"
        onCancel={() => setPendingGenerate(null)}
        onOk={() => void commitGenerated()}
        okText="确认落库"
        cancelText="放弃"
        width={720}
      >
        <Alert
          type="info"
          showIcon
          message={`为 ${pendingGenerate?.points.length ?? 0} 个零覆盖需求点生成了 ${pendingGenerate?.cases.length ?? 0} 条用例`}
          description="落库后这些用例会自动挂接到对应需求点（生成即落链）。可在用例库中继续编辑完善。"
          style={{ marginBottom: 12 }}
        />
        <Table
          rowKey={(row: any) => `${row.title}-${row.expected}`}
          size="small"
          dataSource={pendingGenerate?.cases || []}
          pagination={false}
          scroll={{ y: 320 }}
          columns={[
            { title: '标题', dataIndex: 'title', width: 260 },
            { title: '优先级', dataIndex: 'priority', width: 76 },
            { title: '预期', dataIndex: 'expected', render: (value: string) => <span className="regression-muted">{value}</span> },
          ]}
        />
      </Modal>
    </Drawer>
  );
}
