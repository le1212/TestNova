/** 执行详情抽屉内容：结果、执行信息、缺陷与执行备注。 */
import { Button, Image, Tag } from 'antd';
import { LinkOutlined, RobotOutlined } from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import { formatDate } from '../../../shared/lib/date';
import { UserAvatar } from '../../../shared/ui';
import { executionModeTag, RESULT_MAP } from '../../../entities/execution';

const markdownComponents = {
  img: ({ src, alt }: { src?: string; alt?: string }) => (
    <Image src={src?.startsWith('/api/execution/attachments/') && !src.includes('?') ? `${src}?token=${encodeURIComponent(localStorage.getItem('tcm_token') || '')}` : src} alt={alt || '执行备注图片'} preview={{ mask: '预览' }} />
  ),
};

function formatDuration(value: unknown) {
  const duration = Number(value || 0);
  return duration > 0 ? `${(duration / 1000).toFixed(1)}s` : '—';
}

function historyModeLabel(history: any) {
  return executionModeTag(history.execution_mode).label;
}

export default function CaseHistoryDetail({
  history,
  canOptimize,
  optimizing,
  onOptimize,
}: {
  history: any;
  /** 是否展示「按此次执行优化」入口：仅负责人/管理员、手工执行、且有备注或失败/阻塞/跳过证据 */
  canOptimize: boolean;
  optimizing: boolean;
  onOptimize: (historyId: number) => void;
}) {
  const result = RESULT_MAP[history.result];
  const note = history.note || '';
  return (
    <div className="case-history-detail">
      <div className="case-history-detail-status">
        <Tag color={result?.color}>● {result?.label || history.result}</Tag>
        <strong>{historyModeLabel(history)}</strong>
        <Tag className="case-history-version">{history.execution_mode === 'automation' ? '版本执行' : (history.version_name || '版本执行')}</Tag>
      </div>
      <div className="case-history-detail-meta">
        <div><span>执行人</span><strong style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} title={history.executor}>
          {history.execution_mode !== 'automation' && <UserAvatar name={history.executor} size={18} />}
          {history.execution_mode === 'automation' ? 'automation' : (history.executor || '未署名执行人')}
        </strong></div>
          <div><span>执行时间</span><strong>{formatDate(history.executed_at, 'YYYY-MM-DD HH:mm:ss')}</strong></div>
        <div><span>耗时</span><strong>{formatDuration(history.duration_ms)}</strong></div>
      </div>
      {(history.defect_id || history.defect_url) && (
        <div className="case-history-defect-state">
          <Tag color="error">存在缺陷</Tag>
          <a href={history.defect_url || `/defects?open=${history.defect_id}`} target="_blank" rel="noopener noreferrer"><LinkOutlined /> 打开缺陷</a>
        </div>
      )}
      {(note || canOptimize) && (
        <section className="case-history-detail-section">
          <div className="case-history-note-head">
            <span className="case-detail-field-label">执行备注</span>
            {canOptimize && (
              <Button
                size="small"
                type="link"
                icon={<RobotOutlined />}
                loading={optimizing}
                onClick={() => onOptimize(Number(history.id))}
              >
                按此次执行优化
              </Button>
            )}
          </div>
          {note ? (
            <div className="msg-markdown case-history-note">
              {note.includes('自动化执行') ? <div style={{ whiteSpace: 'pre-wrap' }}>{note}</div> : <ReactMarkdown components={markdownComponents}>{note}</ReactMarkdown>}
            </div>
          ) : (
            <div className="muted case-history-note-empty">该记录没有备注；失败、阻塞或跳过会使用实际表现/原因作为证据。</div>
          )}
        </section>
      )}
    </div>
  );
}
