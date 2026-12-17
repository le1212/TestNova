/** 覆盖驾驶舱：把文档身份、覆盖缺口指标与"下一步动作"收进同一块头部，替代原先分散的上下文条与统计条。 */
import { Button, Dropdown, Tag, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import {
  DeleteOutlined, EditOutlined, EllipsisOutlined, ExportOutlined, FileTextOutlined,
  PartitionOutlined, PictureOutlined, RobotOutlined, ShareAltOutlined,
} from '@ant-design/icons';
import type { RequirementDocument } from '../../../entities/requirement';

export interface CoverageStat {
  total: number;
  confirmed: number;
  covered: number;
  uncovered: number;
  /** 被已有 E2E 场景经过的点数（链路覆盖，不计入 covered） */
  linkCovered: number;
  cases: number;
  testPoints: number;
  comments: number;
}

interface MetricTile {
  key: string;
  label: string;
  value: number | string;
  hint: string;
  tone: 'default' | 'success' | 'warning' | 'danger' | 'accent';
  active?: boolean;
  onClick?: () => void;
}

interface RequirementCoverageHeaderProps {
  doc: RequirementDocument;
  stat: CoverageStat;
  coverageRate: number;
  /** 尚无测试点的需求点数，用于决定主 CTA 的语义 */
  missingTestPoints: number;
  /** 表格勾选的需求点数：> 0 时主 CTA 优先按勾选范围提取 */
  selectedPointCount: number;
  /** 文档级筛选态，命中的指标瓦片高亮 */
  coveredFilterOn: boolean;
  uncoveredFilterOn: boolean;
  confirmedFilterOn: boolean;
  /** 质量体检问题数（null = 还没体检） */
  qualityIssueCount: number | null;
  /** 文档级理解摘要状态（null = 尚未查询） */
  docSummaryStatus: 'none' | 'completed' | 'stale' | 'failed' | null;
  onOpenSummary: () => void;
  onShowCovered: () => void;
  onShowUncovered: () => void;
  onToggleConfirmed: () => void;
  onOpenQuality: () => void;
  onOpenRaw: () => void;
  onOpenMap: () => void;
  onOpenScenario: () => void;
  onOpenPrototypes: () => void;
  onExport: (format: string) => void;
  onEdit: () => void;
  onDelete: () => void;
  /** 主 CTA：带着"补缺口"的意图打开测试点工作台 */
  onExtract: () => void;
}

const EXPORT_ITEMS: MenuProps['items'] = [
  { key: 'xlsx', label: '导出 xlsx' },
  { key: 'yaml', label: '导出 yaml' },
  { key: 'csv', label: '导出 CSV（推荐）' },
  { key: 'md', label: '导出 Markdown' },
  { type: 'divider' },
  { key: 'docx', label: '导出 Word（.docx）' },
  { key: 'pdf', label: '导出 PDF' },
];

/** 主 CTA 跟随缺口走：有勾选优先按勾选范围提取，其次补覆盖，再补测试点，最后才是纯生成用例。 */
function primaryAction(stat: CoverageStat, missingTestPoints: number, selectedPointCount: number) {
  if (selectedPointCount) {
    return { label: `提取测试点（已选 ${selectedPointCount}）`, tip: `只为勾选的 ${selectedPointCount} 个需求点提取测试点` };
  }
  if (stat.uncovered) {
    return { label: `补齐未覆盖（${stat.uncovered}）`, tip: `为 ${stat.uncovered} 个未覆盖的需求点提取测试点并生成用例` };
  }
  if (missingTestPoints) {
    return { label: `提取测试点（${missingTestPoints}）`, tip: `还有 ${missingTestPoints} 个需求点没有测试点` };
  }
  return { label: '生成用例', tip: `基于 ${stat.testPoints} 个测试点生成用例` };
}

export default function RequirementCoverageHeader({
  doc,
  stat,
  coverageRate,
  missingTestPoints,
  selectedPointCount,
  coveredFilterOn,
  uncoveredFilterOn,
  confirmedFilterOn,
  qualityIssueCount,
  docSummaryStatus,
  onOpenSummary,
  onShowCovered,
  onShowUncovered,
  onToggleConfirmed,
  onOpenQuality,
  onOpenRaw,
  onOpenMap,
  onOpenScenario,
  onOpenPrototypes,
  onExport,
  onEdit,
  onDelete,
  onExtract,
}: RequirementCoverageHeaderProps) {
  const tiles: MetricTile[] = [
    { key: 'total', label: '需求点', value: stat.total, hint: '当前文档拆出的全部需求点', tone: 'default' },
    { key: 'confirmed', label: '已确认', value: stat.confirmed, hint: '点击筛选待确认范围', tone: 'success', active: confirmedFilterOn, onClick: onToggleConfirmed },
    { key: 'uncovered', label: '未覆盖', value: stat.uncovered, hint: '无点级专项用例的需求点（E2E 不计入），点击只看缺口', tone: 'danger', active: uncoveredFilterOn, onClick: onShowUncovered },
    { key: 'cases', label: '关联用例', value: stat.cases, hint: '已落到需求点上的用例总数', tone: 'accent' },
    { key: 'testPoints', label: '测试点', value: stat.testPoints, hint: '需求点与用例之间的中间层', tone: 'warning' },
    {
      key: 'quality',
      label: '质量问题',
      value: qualityIssueCount ?? '—',
      hint: '导入质量体检：粒度、描述完整性与分类，点击查看清单',
      tone: qualityIssueCount ? 'danger' : 'success',
      onClick: onOpenQuality,
    },
  ];

  // 主 CTA 跟随缺口走：先补覆盖，再补测试点，最后才是纯生成用例
  const primary = primaryAction(stat, missingTestPoints, selectedPointCount);

  const moreItems: MenuProps['items'] = [
    { key: 'edit', icon: <EditOutlined />, label: '编辑文档信息' },
    { type: 'divider' },
    { key: 'delete', icon: <DeleteOutlined />, label: '删除需求文档', danger: true },
  ];

  return (
    <section className="requirements-cockpit">
      <div className="requirements-cockpit-head">
        <div className="requirements-cockpit-identity">
          <div className="requirements-cockpit-title-row">
            <h3 title={doc.name}>{doc.name}</h3>
            {doc.version && <Tag className="requirements-version-tag">{doc.version}</Tag>}
            {doc.source_file && (
              <Tooltip title={`来源文件：${doc.source_file}`}>
                <span className="requirements-source-chip"><FileTextOutlined />{doc.source_file}</span>
              </Tooltip>
            )}
          </div>
          <p className="requirements-cockpit-desc">{doc.description || '暂无需求概述'}</p>
        </div>
        <div className="requirements-cockpit-actions">
          <Tooltip title={doc.raw_content ? '' : '该需求文档暂无原文，点击可基于需求点生成或手动补充'}>
            <Button size="small" icon={<FileTextOutlined />} onClick={onOpenRaw}>查看原文</Button>
          </Tooltip>
          <Button size="small" icon={<ShareAltOutlined />} onClick={onOpenMap}>思维导图</Button>
          <Button size="small" icon={<PartitionOutlined />} onClick={onOpenScenario}>业务场景</Button>
          <Tooltip title="原型画板：查看设计标注包并把画板绑定到本文档章节">
            <Button size="small" icon={<PictureOutlined />} onClick={onOpenPrototypes}>原型</Button>
          </Tooltip>
          <Tooltip title={docSummaryStatus === 'stale' ? '文档已变更，理解摘要待更新' : '文档级 AI 理解摘要：主题/术语/规则'}>
            <Button size="small" icon={<RobotOutlined />} onClick={onOpenSummary}>
              理解摘要{docSummaryStatus === 'stale' ? '（待更新）' : ''}
            </Button>
          </Tooltip>
          <Dropdown menu={{ items: EXPORT_ITEMS, onClick: ({ key }) => onExport(key) }}>
            <Button size="small" icon={<ExportOutlined />}>导出</Button>
          </Dropdown>
          <Dropdown
            menu={{
              items: moreItems,
              onClick: ({ key }) => {
                if (key === 'edit') onEdit();
                if (key === 'delete') onDelete();
              },
            }}
          >
            <Button size="small" icon={<EllipsisOutlined />} aria-label="更多文档操作" />
          </Dropdown>
          <Tooltip title={primary.tip}>
            <Button type="primary" size="small" icon={<RobotOutlined />} onClick={onExtract}>{primary.label}</Button>
          </Tooltip>
        </div>
      </div>

      <button
        type="button"
        className={`requirements-coverage-bar${coveredFilterOn ? ' is-active' : ''}`}
        onClick={onShowCovered}
        title="点击只看已覆盖的需求点"
      >
        <span className="requirements-coverage-text">
          点级已覆盖 <b>{stat.covered}/{stat.total}</b>（{coverageRate}%）
          {stat.linkCovered > 0 && <em>· E2E 链路覆盖 {stat.linkCovered}</em>}
          {stat.uncovered > 0 && <em>· 缺口 {stat.uncovered}</em>}
        </span>
        <span className="requirements-coverage-track" aria-hidden="true">
          <i style={{ width: `${coverageRate}%` }} />
        </span>
      </button>

      <div className="requirements-cockpit-metrics" role="group" aria-label="文档覆盖指标">
        {tiles.map((tile) => {
          const interactive = Boolean(tile.onClick);
          return (
            <div
              key={tile.key}
              className={`requirements-tile metric-${tile.tone}${interactive ? ' is-clickable' : ''}${tile.active ? ' is-active' : ''}`}
              onClick={tile.onClick}
              role={interactive ? 'button' : undefined}
              tabIndex={interactive ? 0 : undefined}
              onKeyDown={interactive ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); tile.onClick?.(); } } : undefined}
              title={tile.hint}
            >
              <span className="requirements-tile-label">{tile.label}</span>
              <span className="requirements-tile-value">{tile.value}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
