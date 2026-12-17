/**
 * AI 工作台单条消息视图（AI 工作台页与悬浮 Agent 抽屉共用）。
 * memo 化：流式更新只重渲染最后一条，长会话不重复解析历史 markdown。
 */
import { memo } from 'react';
import { SafetyCertificateOutlined, ToolOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChatImageGallery } from './chat-image-tray';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { assistantBallEmotion } from '../model/emotion';
import { approvalInputLines, approvalReasonText, approvalRiskLabel, approvalStatusText } from '../model/approvalUtils';
import { formatExactMessageTime, formatToolOutput, groupToolRuns, isEmptyToolOutput, normalizeMarkdownTables, toolResultSummary } from '../model/chatUtils';
import { toolLabel } from '../config/toolLabels';
import type { ChatImageRef } from '../lib/chatImages';
import type { ToolApproval } from '../model/chatUtils';

const WORK_MARKDOWN_COMPONENTS = { table: ({ children }: any) => <div className="markdown-table-wrap"><table>{children}</table></div> };

export interface WorkChatMessageProps {
  role: string;
  content: string;
  images?: ChatImageRef[];
  timeIso?: string;
  timeText: string;
  pending: boolean;
  streaming: boolean;
  toolCalls?: any[];
  /** 本轮出现的高风险工具审批（仅助手消息携带） */
  approvals?: ToolApproval[];
  onDecideApproval?: (approvalId: string, approved: boolean) => void;
}

const WorkChatMessage = memo(function WorkChatMessage({
  role,
  content,
  images,
  timeIso,
  timeText,
  pending,
  streaming,
  toolCalls,
  approvals,
  onDecideApproval,
}: WorkChatMessageProps) {
  const toolRuns = groupToolRuns(toolCalls || []);
  const awaitingApproval = Boolean(approvals?.some((approval) => approval.status === 'pending' || approval.status === 'submitting'));
  return (
    <div className={`ai-msg ${role}${pending ? ' pending' : ''}`}>
      <div className="role-tag">
        {role === 'user' ? '我' : <GrokBall emotion={assistantBallEmotion(streaming && !content, content)} size={26} lite />}
      </div>
      <div className="body">
        <time className="ai-msg-time" dateTime={timeIso} title={formatExactMessageTime(timeIso)}>{timeText}</time>
        <ChatImageGallery images={images} />
        {approvals?.length ? (
          <div className="ai-approvals">
            {approvals.map((approval) => {
              const fields = approvalInputLines(approval.input);
              return (
                <div key={approval.id} className={`ai-approval ${approval.status}`}>
                  <div className="ai-approval-head">
                    <span className="ai-approval-title"><SafetyCertificateOutlined /> 需要确认：{toolLabel(approval.name)}</span>
                    <span className="ai-approval-risk">{approvalRiskLabel(approval.risk, approval.name)}</span>
                  </div>
                  <div className="ai-approval-hint">该操作需要你确认后才会执行。</div>
                  {fields.length > 0 && (
                    <div className="ai-approval-input">
                      {fields.map((field, index) => (
                        <div key={`${field.label}-${index}`} className="ai-approval-field-row">
                          <span className="ai-approval-field-label">{field.label}</span>
                          <span className="ai-approval-field-value">{field.value}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="ai-approval-foot">
                    <span className="ai-approval-state">{approvalStatusText(approval)}</span>
                    {approval.reason && approval.status !== 'approved' && approval.status !== 'denied' && (
                      <span className="ai-approval-reason">{approvalReasonText(approval.reason)}</span>
                    )}
                    {(approval.status === 'pending' || approval.status === 'submitting') && onDecideApproval && (
                      <span className="ai-approval-actions">
                        <Button size="small" disabled={approval.status === 'submitting'} onClick={() => onDecideApproval(approval.id, false)}>拒绝</Button>
                        <Button size="small" type="primary" loading={approval.status === 'submitting'} onClick={() => onDecideApproval(approval.id, true)}>允许执行</Button>
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
        {toolRuns.length > 0 && (
          <details className="tool-trace" open={!content && streaming}>
            <summary>
              <span className="tool-trace-title"><ToolOutlined /> 已执行 {toolRuns.length} 项操作</span>
              <span className="tool-trace-state">{toolRuns.some((run) => run.status === 'running') ? '处理中' : '已完成'}</span>
            </summary>
            <div className="tool-trace-list">
              {toolRuns.map((run) => (
                <div key={run.key} className={`tool-trace-row${run.isError ? ' is-error' : ''}`}>
                  <span className="tool-trace-name">{toolLabel(run.name)}</span>
                  {run.calls.length > 1 && <span className="tool-trace-count">{run.calls.length} 次</span>}
                  <span className="tool-trace-result">{run.status === 'running' ? '正在执行…' : toolResultSummary(run.name, run.output, run.isError)}</span>
                  {!run.isError && !isEmptyToolOutput(run.output) && <details className="tool-trace-detail"><summary>查看原始结果</summary><pre>{formatToolOutput(run.output)}</pre></details>}
                </div>
              ))}
            </div>
          </details>
        )}
        {content ? (
          <div className="msg-markdown">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={WORK_MARKDOWN_COMPONENTS}>
              {normalizeMarkdownTables(content)}
            </ReactMarkdown>
          </div>
        ) : pending && !awaitingApproval ? (
          <div className="ai-thinking">
            <GrokBall emotion={toolRuns.some((run) => run.status === 'running') ? GROK_EMOTION.network : GROK_EMOTION.thinking} size={20} />
            正在处理
          </div>
        ) : null}
      </div>
    </div>
  );
});

export default WorkChatMessage;
