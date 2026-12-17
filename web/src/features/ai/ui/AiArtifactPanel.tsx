import {
  useState } from 'react';
import { Button,
  Checkbox,
  Popconfirm,
  Space,
  Tag,
  Tooltip,
  Empty,
} from 'antd';
import {
  BugOutlined,
  CaretRightOutlined,
  CheckCircleOutlined,
  DeleteOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  ReloadOutlined,
  SaveOutlined,
} from '@ant-design/icons';

type AiTodo = { id: number; content: string; status: string; kind?: 'step' | 'action'; ref?: string | null };

type ArtifactPanelProps = {
  points: any[];
  aiTodos: AiTodo[];
  onToggleTodo: (id: number, status: string) => void;
  onDeleteTodo: (id: number) => void;
  indexBreaker: { paused: boolean; streak: number; resumeInMs: number } | null;
  vectorJobs: any[];
  retryingJobId: number | null;
  onRetryJob: (id: number) => void;
  onDeleteJob: (id: number) => void;
  genCases: any[];
  analysis: any;
  reportDraft: { name: string } | null;
  rounds: any[];
  selectedRound: number | null;
  savingArtifact: boolean;
  onSaveTestPointArtifact: () => void;
  onOpenCaseGeneration: () => void;
  onOpenCaseImport: () => void;
  onCreateReportDraft: (analysis: any, round: any) => void;
  onSaveReportArtifact: () => void;
};

const REF_EXISTS: Record<string, (a: { points: any[]; genCases: any[]; analysis: any; reportDraft: any }) => boolean> = {
  test_points: (a) => a.points.length > 0,
  gen_cases: (a) => a.genCases.length > 0,
  analysis: (a) => Boolean(a.analysis),
  report: (a) => Boolean(a.reportDraft),
};

export default function AiArtifactPanel({
  points,
  aiTodos,
  onToggleTodo,
  onDeleteTodo,
  indexBreaker,
  vectorJobs,
  retryingJobId,
  onRetryJob,
  onDeleteJob,
  genCases,
  analysis,
  reportDraft,
  rounds,
  selectedRound,
  savingArtifact,
  onSaveTestPointArtifact,
  onOpenCaseGeneration,
  onOpenCaseImport,
  onCreateReportDraft,
  onSaveReportArtifact,
}: ArtifactPanelProps) {
  const [jobsOpen, setJobsOpen] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const actionTodos = aiTodos.filter((todo) => todo.kind === 'action');
  const stepTodos = aiTodos.filter((todo) => todo.kind !== 'action');
  const doneTodos = aiTodos.filter((todo) => todo.status === 'completed');
  const failedJobs = vectorJobs.filter((job) => job.status === 'failed');
  const hasArtifacts = points.length > 0 || genCases.length > 0 || Boolean(analysis) || Boolean(reportDraft) || aiTodos.length > 0;
  const artifactExists = (ref?: string | null) => (ref && REF_EXISTS[ref] ? REF_EXISTS[ref]({ points, genCases, analysis, reportDraft }) : false);

  const deleteIcon = (label: string, onConfirm: () => void) => (
    // 弹层挂到整个产物分区而不是触发按钮的窄行：行宽会把确认框挤变形，列表的 overflow 也会把它裁掉
    <Popconfirm
      title={label}
      okText="删除"
      cancelText="取消"
      getPopupContainer={(node) => (node.closest('.ai-artifact') as HTMLElement) || document.body}
      onConfirm={onConfirm}
    >
      <Button aria-label={label} size="small" type="text" danger icon={<DeleteOutlined />} style={{ width: 22, height: 22, padding: 0 }} />
    </Popconfirm>
  );

  const actionRow = (todo: AiTodo) => {
    const done = todo.status === 'completed';
    const ready = artifactExists(todo.ref);
    return (
      <div key={todo.id} style={{ position: 'relative', display: 'flex', alignItems: 'flex-start', gap: 4 }}>
        <Checkbox checked={done} onChange={() => onToggleTodo(todo.id, done ? 'pending' : 'completed')} style={{ marginTop: 0 }} /* Checkbox 与文本光学对齐 */ />
        <Tooltip title={todo.content}>
          <span
            style={{
              flex: 1,
              fontSize: 13,
              color: done ? 'var(--ink-muted)' : undefined,
              textDecoration: done ? 'line-through' : undefined,
              overflow: 'hidden',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
            }}
          >
            {todo.content}
            {todo.status === 'in_progress' && <Tag color="processing" style={{ marginInlineStart: 6 }}>进行中</Tag>}
          </span>
        </Tooltip>
        {todo.ref && !done && (
          <Tooltip title={ready ? '查看对应产物' : 'AI 尚未生成对应产物'}>
            <Button size="small" type="link" disabled={!ready} style={{ padding: 0, height: 22 }} onClick={() => {
              document.querySelector(`[data-artifact="${todo.ref}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            }}>去处理</Button>
          </Tooltip>
        )}
        {deleteIcon('删除该待办？', () => onDeleteTodo(todo.id))}
      </div>
    );
  };

  const stepRow = (todo: AiTodo) => {
    const done = todo.status === 'completed';
    return (
      <div key={todo.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <Checkbox checked={done} onChange={() => onToggleTodo(todo.id, done ? 'pending' : 'completed')} />
        <Tooltip title={todo.content}>
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: done ? 'var(--ink-muted)' : undefined, textDecoration: done ? 'line-through' : undefined }}>
            {todo.content}
          </span>
        </Tooltip>
        {deleteIcon('删除该步骤？', () => onDeleteTodo(todo.id))}
      </div>
    );
  };

  return (
    <aside className="ai-artifacts">
      <div className="ai-pane-title"><span>待办清单</span><FileTextOutlined /></div>
      {!hasArtifacts && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="AI 的待办与任务产物会显示在这里" />}

      <section className={`ai-artifact${actionTodos.length ? ' ai-artifact-attention' : ''}`}>
        <div className="ai-artifact-head"><span><ExperimentOutlined /> 需要你处理</span><Tag>{actionTodos.length}</Tag></div>
        <div className="ai-artifact-list">
          {actionTodos.map(actionRow)}
          {!actionTodos.length && <span className="muted" style={{ fontSize: 12 }}>✓ 暂无需要你处理的事项</span>}
        </div>
      </section>

      <section className="ai-artifact">
        <div className="ai-artifact-head"><span><FileTextOutlined /> 产物与草稿</span></div>
        <div className="ai-artifact-list">
          <div className="ai-product-row">
            <span className="ai-product-name"><ExperimentOutlined /> 测试点 <Tag style={{ marginInlineEnd: 0 }}>{points.length}</Tag></span>
            <Button size="small" type="primary" icon={<SaveOutlined />} loading={savingArtifact} disabled={!points.length} onClick={onSaveTestPointArtifact}>写入需求管理</Button>
          </div>
          <div className="ai-product-row">
            <span className="ai-product-name"><FileTextOutlined /> 用例草稿 <Tag style={{ marginInlineEnd: 0 }}>{genCases.length}</Tag></span>
            <Button size="small" type="primary" icon={<CheckCircleOutlined />} disabled={!genCases.length} onClick={onOpenCaseImport}>写入用例库</Button>
          </div>
          {analysis && (
            <div className="ai-product-row">
              <span className="ai-product-name"><BugOutlined /> 失败分析 <Tag style={{ marginInlineEnd: 0 }}>{analysis.bug_reports?.length || 0}</Tag></span>
              <Button size="small" onClick={() => onCreateReportDraft(analysis, rounds.find((item) => item.id === selectedRound))}>生成报告草稿</Button>
            </div>
          )}
          {reportDraft && (
            <div className="ai-product-row">
              <span className="ai-product-name"><FileTextOutlined /> 报告草稿</span>
              <Button size="small" type="primary" icon={<SaveOutlined />} loading={savingArtifact} onClick={onSaveReportArtifact}>保存到测试报告</Button>
            </div>
          )}
          {!points.length && !genCases.length && !analysis && !reportDraft && (
            <span className="muted" style={{ fontSize: 12 }}>AI 生成的测试点、用例草稿与报告会显示在这里</span>
          )}
        </div>
      </section>

      {vectorJobs.length > 0 && (
        <section className="ai-artifact ai-artifact-index">
          <div
            className={`ai-index-summary${failedJobs.length ? ' has-failed' : ''}`}
            onClick={() => setJobsOpen((open) => !open)}
          >
            <CaretRightOutlined rotate={jobsOpen ? 90 : 0} />
            <span className="ai-index-summary-text">
              {failedJobs.length
                ? `索引任务 ${vectorJobs.length} · ${failedJobs.length} 条失败${indexBreaker?.paused ? ' · 自动索引已暂停' : ''}`
                : `✓ 索引任务 ${vectorJobs.length} 条已完成`}
            </span>
          </div>
          {jobsOpen && (
            <>
              {indexBreaker?.paused && (
                <div className="ai-artifact-summary" style={{ color: '#b45309' }}>
                  Embedding 接口异常：{failedJobs[0]?.error || '原因未知'}。自动索引已暂停（约 {Math.ceil(indexBreaker.resumeInMs / 60000)} 分钟后随保存自动恢复）；修复配置后可点重试立即重建。
                </div>
              )}
              <div className="ai-artifact-list ai-vector-list">
                {vectorJobs.map((job) => {
                  const failed = job.status === 'failed';
                  return (
                    <div key={job.id} className="ai-vector-row">
                      <Tag color={failed ? 'error' : job.status === 'completed' ? 'success' : 'processing'} style={{ marginInlineEnd: 0 }}>
                        {failed ? '失败' : job.status === 'completed' ? '完成' : job.status === 'running' ? '执行中' : '排队'}
                      </Tag>
                      <Tooltip title={job.error || `已处理 ${job.completed || 0}/${job.total || 0} 分块`}>
                        <span className="ai-vector-text">
                          {job.completed || 0}/{job.total || 0} 分块 · {(job.updated_at || '').slice(5, 16)}
                          {job.error && ' ⚠'}
                        </span>
                      </Tooltip>
                      {failed && (
                        <Tooltip title="重试">
                          <Button size="small" type="text" icon={<ReloadOutlined />} loading={retryingJobId === job.id} style={{ width: 20, height: 20, padding: 0 }} onClick={() => onRetryJob(job.id)} />
                        </Tooltip>
                      )}
                      {deleteIcon('从列表移除该任务？', () => onDeleteJob(job.id))}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>
      )}

      {stepTodos.length > 0 && (
        <section className="ai-artifact">
          <div className="ai-artifact-head" style={{ cursor: 'pointer' }} onClick={() => setStepsOpen((open) => !open)}>
            <span><CaretRightOutlined rotate={stepsOpen ? 90 : 0} /> AI 执行步骤</span><Tag>{stepTodos.length}</Tag>
          </div>
          {stepsOpen && <div className="ai-artifact-list">{stepTodos.map(stepRow)}</div>}
        </section>
      )}
    </aside>
  );
}
