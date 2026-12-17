import {
  Button,
  Drawer,
  Input,
  List,
  Select,
  Space,
  Tag,
  Tooltip,
  Empty,
} from 'antd';
import { CommentOutlined, DeleteOutlined, EditOutlined, FileTextOutlined, LinkOutlined, RobotOutlined } from '@ant-design/icons';
import { DangerConfirm, GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { AiSections, type AiSection } from '../../../entities/requirement';

import PointTestabilityCheck from './PointTestabilityCheck';
import type { LinkedCase, PersistedTestPoint, RequirementComment, RequirementPoint, RequirementPointStatus } from '../../../entities/requirement';

/** AI 深度分析结果（requirement_point_ai_analysis 的 content_json） */
interface PointAnalysis {
  understanding?: string[];
  acceptance_criteria?: string[];
  risks?: string[];
  test_scenarios?: string[];
  coverage_suggestions?: string[];
  updated_at?: string;
}

/** AI 润色建议（requirement_point_polish 的 content_json）：只针对描述，标题不动 */
interface PointPolish {
  description: string;
  summary?: string;
  notes?: string[];
  updated_at?: string;
}

type RequirementPointDrawerProps = {
  open: boolean;
  point: RequirementPoint | null;
  cases: LinkedCase[];
  comments: RequirementComment[];
  commentText: string;
  commentSending: boolean;
  /** 归属到该需求点的测试点（追溯链中间层） */
  testPoints: PersistedTestPoint[];
  /** AI 深度分析结果（requirement_point_ai_analysis） */
  analysis: PointAnalysis | null;
  analysisLoading: boolean;
  analysisSections: AiSection[];
  priorityColor: Record<string, string>;
  statusMap: Record<string, { label: string; color: string }>;
  onClose: () => void;
  onStatusChange: (status: RequirementPointStatus) => void;
  onEdit: () => void;
  onDelete: () => void;
  onCommentTextChange: (value: string) => void;
  onSendComment: () => void;
  /** 已有结果时传 true 强制重新生成（绕过缓存） */
  onRunAnalysis: (force?: boolean) => void;
  /** 仅手动创建的文档可用：导入文档的需求点与原文保持来源一致，不提供润色 */
  polishAvailable: boolean;
  /** AI 润色建议（有缓存；null 表示尚无建议） */
  polish: PointPolish | null;
  polishLoading: boolean;
  /** 采用中：采用与放弃都要锁定，避免双写 */
  polishApplying: boolean;
  /** 已有建议时传 true 强制重新润色（绕过缓存，重新计费） */
  onRunPolish: (force?: boolean) => void;
  onApplyPolish: () => void;
  onDiscardPolish: () => void;
  /** 在原文中定位该需求点所在章节 */
  onOpenRaw: () => void;
  /** 按当前需求点范围打开测试点工作台并自动发起提取，结果归属到该需求点 */
  onExtractTestPoints: () => void;
  /** 从用例库批量挑选已有用例挂接到该需求点（与 AI 生成用例并列的补齐路径） */
  onOpenCasePicker: () => void;
};

export default function RequirementPointDrawer({
  open,
  point,
  cases,
  comments,
  commentText,
  commentSending,
  testPoints,
  analysis,
  analysisLoading,
  analysisSections,
  priorityColor,
  statusMap,
  onClose,
  onStatusChange,
  onEdit,
  onDelete,
  onCommentTextChange,
  onSendComment,
  onRunAnalysis,
  polishAvailable,
  polish,
  polishLoading,
  polishApplying,
  onRunPolish,
  onApplyPolish,
  onDiscardPolish,
  onOpenRaw,
  onExtractTestPoints,
  onOpenCasePicker,
}: RequirementPointDrawerProps) {
  return (
    <Drawer
      title={point ? '需求点详情' : '详情'}
      open={open}
      onClose={onClose}
      width={560}
      extra={point && (
        <Space>
          <Select
            size="small"
            value={point.status}
            onChange={onStatusChange}
            options={Object.entries(statusMap).map(([value, item]) => ({ value, label: item.label }))}
            style={{ width: 100 }}
          />
          <Tooltip title={testPoints.length ? '提取 / 维护该需求点的测试点' : '按需求点描述提取测试点，结果自动归属到该需求点'}>
            <Button size="small" icon={<RobotOutlined />} aria-label="提取测试点" onClick={onExtractTestPoints} />
          </Tooltip>
          <Tooltip title="在原文中查看"><Button size="small" icon={<FileTextOutlined />} onClick={onOpenRaw} /></Tooltip>
          <Button size="small" icon={<EditOutlined />} onClick={onEdit}>编辑</Button>
          <DangerConfirm title="删除该需求点？" onConfirm={onDelete}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </DangerConfirm>
        </Space>
      )}
    >
      {point && (
        <div>
          <div style={{ marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 17, lineHeight: 1.5 }}>{point.title}</h3>
            <Space style={{ marginTop: 8 }} size={4}>
              <Tag color={priorityColor[point.priority]}>{point.priority || 'P2'}</Tag>
              <Tag color={statusMap[point.status]?.color}>{statusMap[point.status]?.label}</Tag>
              <Tag>{point.category || '未分类'}</Tag>
              {point.case_count
                ? <Tag className="requirements-coverage-tag is-covered">已覆盖 {point.case_count}</Tag>
                : <Tag className="requirements-coverage-tag is-uncovered">未覆盖</Tag>}
            </Space>
          </div>

          <div className="card-panel" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>需求描述</div>
            <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.8 }}>{point.description || '（无描述）'}</div>
          </div>

          {polishAvailable && (
            <div className="card-panel" style={{ padding: '12px 14px', marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>AI 润色（资深产品经理）</span>
                <Button size="small" icon={<RobotOutlined />} loading={polishLoading} onClick={() => onRunPolish(polish ? true : undefined)}>
                  {polish ? '重新润色' : '开始润色'}
                </Button>
              </div>
              {polishLoading ? (
                <div style={{ textAlign: 'center', padding: '18px 0' }}><GrokBall emotion={GROK_EMOTION.thinking} size={28} lite label="润色中" /></div>
              ) : polish ? (
                <>
                  {polish.summary && <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>润色说明：{polish.summary}</div>}
                  <div className="requirements-polish-text">{polish.description}</div>
                  {!!polish.notes?.length && (
                    <ul className="requirements-polish-notes">
                      {polish.notes.map((note, index) => <li key={index}>{note}</li>)}
                    </ul>
                  )}
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <Button type="primary" size="small" loading={polishApplying} onClick={onApplyPolish}>采用此描述</Button>
                    <Button size="small" disabled={polishApplying} onClick={onDiscardPolish}>放弃</Button>
                  </div>
                </>
              ) : (
                <div className="muted" style={{ fontSize: 12, padding: '4px 0' }}>
                  以资深产品经理视角重写描述：明确规则与边界、消除歧义；标题与优先级保持不变，采用前先预览（有缓存，重复点击不重复计费）。
                </div>
              )}
            </div>
          )}

          <div className="card-panel" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>测试点（{testPoints.length}）</div>
            {!testPoints.length ? (
              <div className="muted" style={{ fontSize: 12, padding: '6px 0' }}>
                暂无归属的测试点，点击右上角「提取测试点」按需求点描述提取，结果会自动归属到该需求点。
              </div>
            ) : testPoints.map((item) => (
              <div key={item.id} style={{ padding: '6px 0', borderBottom: '1px solid #f0f1f4', fontSize: 13, display: 'flex', gap: 8, alignItems: 'center' }}>
                <Tag className={`requirements-source-tag ${item.source === 'user' ? 'is-user' : 'is-ai'}`}>{item.source === 'user' ? '用户' : 'AI'}</Tag>
                <span className="text-ellipsis" style={{ flex: 1 }}>{item.title}</span>
                {item.category && <Tag className="requirements-category-tag">{item.category}</Tag>}
              </div>
            ))}
          </div>

          <div className="card-panel" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span className="muted" style={{ fontSize: 12 }}>关联用例（{cases.length}）</span>
              <Button size="small" type="link" icon={<LinkOutlined />} onClick={onOpenCasePicker}>从用例库关联</Button>
            </div>
            {!cases.length ? (
              <div className="muted" style={{ fontSize: 12, padding: '6px 0' }}>暂无关联用例</div>
            ) : cases.map((item) => (
              <div key={item.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid #f0f1f4', fontSize: 13, cursor: 'pointer' }} onClick={() => window.open(`/cases/${item.id}`, '_blank')}>
                <span style={{ color: priorityColor[item.priority || 'P2'] }}>{item.priority}</span>
                <span className="text-ellipsis" style={{ flex: 1 }}>{item.title}</span>
                <span className="muted" style={{ fontSize: 12 }}>{item.module_name || '未分类'}</span>
              </div>
            ))}
          </div>

          {/* AI 评审可测性检查：与生成式深度分析并列的判断入口，只读建议 */}
          <PointTestabilityCheck pointId={point.id} />

          <div className="card-panel" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <span className="muted" style={{ fontSize: 12 }}>AI 深度分析</span>
              <Button size="small" icon={<RobotOutlined />} loading={analysisLoading} onClick={() => onRunAnalysis(analysis ? true : undefined)}>
                {analysis ? '重新分析' : '开始分析'}
              </Button>
            </div>
            {analysisLoading ? (
              <div style={{ textAlign: 'center', padding: '18px 0' }}><GrokBall emotion={GROK_EMOTION.thinking} size={28} lite label="分析中" /></div>
            ) : analysisSections.length ? (
              <AiSections sections={analysisSections} />
            ) : (
              <div className="muted" style={{ fontSize: 12, padding: '4px 0' }}>
                {analysis ? '该需求点暂无结构化分析结果，可重新分析。' : '基于需求点内容生成需求理解、验收关注点、风险与建议测试场景（有缓存，重复点击不重复计费）。'}
              </div>
            )}
          </div>

          <div className="card-panel" style={{ padding: '12px 14px' }}>
            <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>留言 / 澄清（{comments.length}）</div>
            <List
              dataSource={comments}
              locale={{ emptyText: <Empty description="暂无留言" image={Empty.PRESENTED_IMAGE_SIMPLE} style={{ padding: 20 }} /> }}
              renderItem={(comment) => (
                <List.Item style={{ padding: '10px 0' }}>
                  <div style={{ width: '100%' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <b style={{ fontSize: 13 }}>{comment.author || '未知用户'}</b>
                      <span className="muted" style={{ fontSize: 11 }}>{comment.created_at?.slice(5, 16)}</span>
                    </div>
                    <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, marginTop: 4, lineHeight: 1.7 }}>{comment.content}</div>
                  </div>
                </List.Item>
              )}
            />
            <div style={{ borderTop: '1px solid #f0f1f4', paddingTop: 8, marginTop: 8 }}>
              <Input.TextArea rows={3} value={commentText} onChange={(event) => onCommentTextChange(event.target.value)} placeholder="提出澄清问题或补充说明" />
              <Button type="primary" size="small" style={{ marginTop: 8 }} loading={commentSending} onClick={onSendComment} disabled={!commentText.trim()} icon={<CommentOutlined />}>发送留言</Button>
            </div>
          </div>
        </div>
      )}
    </Drawer>
  );
}
