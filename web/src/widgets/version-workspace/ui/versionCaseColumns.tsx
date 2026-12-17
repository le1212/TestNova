/** 版本用例表列定义。 */
import { Badge, Space, Tag, Tooltip } from 'antd';
import { QuestionCircleOutlined, UserSwitchOutlined } from '@ant-design/icons';
import { CASE_STATUS_MAP, parseCaseTags } from '../../../entities/case';
import { ExecuteCaseButton } from '../../../features/case-execute';
import { CASE_COLUMN_WIDTHS } from '../model/versionDetailShared';
import { RESULT_MAP } from '../../../entities/execution';
import { LATEST_EXEC_HINT } from '../model/versionDetailShared';

interface VersionCaseColumnDeps {
  navigate: (path: string) => void;
  recordMap: Record<number, any>;
  version: any;
  id: string | number;
  caseTitleWidth: number;
  roundNameMap: Record<number, string>;
  endpointNameMap: Record<number, string>;
}

export function buildVersionCaseColumns(deps: VersionCaseColumnDeps) {
  const {
    navigate,
    recordMap = {},
    version,
    id,
    caseTitleWidth,
    roundNameMap = {},
    endpointNameMap = {},
  } = deps;
  const columns = [
    {
      title: '编号', dataIndex: 'external_id', width: CASE_COLUMN_WIDTHS.externalId, ellipsis: true,
      render: (v: string, r: any) => <a className="version-case-id mono" onClick={() => navigate(`/cases/${r.id}`)}>{v || `PROJECT-GENERAL-${String(r.id).padStart(6, '0')}`}</a>,
    },
    {
      title: '标题', dataIndex: 'title', width: caseTitleWidth, ellipsis: true,
      render: (v: string, r: any) => <a onClick={() => navigate(`/cases/${r.id}`)}>{v}</a>,
    },
    {
      title: '模块', dataIndex: 'module_name', width: CASE_COLUMN_WIDTHS.module, ellipsis: true,
      render: (_: string, r: any) => {
        const path = [r.module1_name, r.module2_name, r.module3_name].filter(Boolean).join(' / ');
        if (!path) return <span className="muted">未分类</span>;
        return (
          <Tooltip title={path}><span className="version-case-module">{r.module1_name}</span></Tooltip>
        );
      },
    },
    {
      title: '优先级', dataIndex: 'priority', width: CASE_COLUMN_WIDTHS.priority,
      render: (v: string) => <Tag className={`version-priority-tag version-priority-${String(v || '').toLowerCase()}`}>{v}</Tag>,
    },
    { title: '类型', dataIndex: 'type', width: CASE_COLUMN_WIDTHS.type, render: (v: string) => v ? <Tag className="version-type-tag">{v}</Tag> : '—' },
    {
      title: '标签', dataIndex: 'tags', width: CASE_COLUMN_WIDTHS.tags, ellipsis: true,
      render: (v: string) => {
        const list = parseCaseTags(v);
        if (!list.length) return <span className="muted">—</span>;
        return (
          <Tooltip title={list.join('、')}>
            <span className="case-tags">
              {list.slice(0, 2).map((tag) => <span className="case-tag" key={tag}>{tag}</span>)}
              {list.length > 2 && <span className="case-tags-more">+{list.length - 2}</span>}
            </span>
          </Tooltip>
        );
      },
    },
    { title: '状态', dataIndex: 'status', width: CASE_COLUMN_WIDTHS.status, render: (v: string) => <Tag className="version-status-tag">{CASE_STATUS_MAP[v] || v}</Tag> },
    {
      title: '执行人', width: CASE_COLUMN_WIDTHS.assignee, ellipsis: true,
      render: (_: any, r: any) => r.assignee_name ? <Tag icon={<UserSwitchOutlined />} color="blue">{r.assignee_name}</Tag> : <span className="muted">未分配</span>,
    },
    {
      title: '最近执行人', width: CASE_COLUMN_WIDTHS.lastExecutor, ellipsis: true,
      render: (_: any, r: any) => {
        const rec = recordMap[r.id];
        return <span className="muted" style={{ fontSize: 13 }}>{rec?.executor || '—'}</span>;
      },
    },
    {
      title: (
        <span className="version-col-title">
          最近执行
          <Tooltip title={LATEST_EXEC_HINT}>
            <QuestionCircleOutlined className="version-col-hint" />
          </Tooltip>
        </span>
      ),
      width: CASE_COLUMN_WIDTHS.lastExec,
      render: (_: any, r: any) => {
        const rec = recordMap[r.id];
        if (!rec || rec.result === 'unexecuted') return <span className="muted">未执行</span>;
        const meta = RESULT_MAP[rec.result] || RESULT_MAP.unexecuted;
        // 用例维度看不到「哪一轮、哪个端」，tooltip 补全来源，保证口径可追溯
        const source = [
          roundNameMap[rec.round_id],
          rec.executed_at?.slice(5, 16),
          rec.executor,
          endpointNameMap[rec.endpoint_id],
        ].filter(Boolean).join(' · ');
        return (
          <Tooltip title={source ? `本版本最近一次：${source}` : undefined}>
            <Space size={4}>
              <Badge color={meta.color} />
              <span style={{ color: meta.color, fontSize: 13 }}>{meta.label}</span>
              <span className="muted" style={{ fontSize: 12 }}>{rec.executed_at?.slice(5, 16)}</span>
            </Space>
          </Tooltip>
        );
      },
    },
    {
      title: '操作', width: CASE_COLUMN_WIDTHS.operation, fixed: 'right' as const,
      render: (_: any, r: any) => <ExecuteCaseButton caseId={r.id} projectId={version?.project_id} caseTitle={r.title} versionId={Number(id)} />,
    },
  ];
  return columns;
}
