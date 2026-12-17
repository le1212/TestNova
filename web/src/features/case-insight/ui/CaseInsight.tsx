/** 展示用例的 AI 分析缓存，并支持按需刷新。 */
import { useEffect, useRef, useState } from 'react';
import { Button, Space } from 'antd';
import { readCaseInsight, runCaseInsight } from '../api/insightClient';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';

interface CaseInsightBasis {
  source_type: string;
  source_id: number;
  title: string;
  excerpt: string;
}

interface CaseInsightData {
  summary: string;
  points: string[];
  suggestions: string[];
  risks: string[];
  requirement_basis?: CaseInsightBasis[];
}

interface CaseInsightResponse {
  insight: CaseInsightData;
  cached: boolean;
  generated_at: string;
  generated_by: string | null;
  content_hash: string;
  exists?: boolean;
}

interface Props {
  caseId: number;
}

/** 摘录默认只显示首句（约 80 字），完整原文按需展开。 */
function shortExcerpt(text: string, max = 80): string {
  const cleaned = text.trim();
  if (cleaned.length <= max) return cleaned;
  const window = cleaned.slice(0, max);
  const endBreak = Math.max(window.lastIndexOf('。'), window.lastIndexOf('！'), window.lastIndexOf('？'), window.lastIndexOf('；'));
  return endBreak > max * 0.4 ? window.slice(0, endBreak + 1) : window;
}

function BasisExcerpt({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const short = shortExcerpt(text);
  if (short === text.trim()) return <div style={{ whiteSpace: 'pre-wrap' }}>{text}</div>;
  return (
    <div style={{ whiteSpace: 'pre-wrap' }}>
      {expanded ? text : short}
      <a className="case-insight-more" onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开全文'}</a>
    </div>
  );
}

/** 项目范围内共享分析结果，由服务端决定是否复用已有结果。 */
export default function CaseInsight({ caseId }: Props) {
  const [insight, setInsight] = useState<CaseInsightData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [meta, setMeta] = useState<Pick<CaseInsightResponse, 'cached' | 'generated_at' | 'generated_by'> | null>(null);
  const reqSeq = useRef(0);

  const applyResponse = (data: CaseInsightResponse) => {
    setInsight(data.insight);
    setMeta({ cached: data.cached, generated_at: data.generated_at, generated_by: data.generated_by });
    setOpen(true);
  };

  const runAnalysis = async (force = false) => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setError(false);
    try {
      const response = await runCaseInsight(caseId, force);
      if (seq !== reqSeq.current) return;
      applyResponse(response.data.data);
    } catch {
      if (seq !== reqSeq.current) return;
      setError(true);
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    setInsight(null);
    setMeta(null);
    setOpen(false);
    setDetailOpen(false);
    setError(false);
    const seq = ++reqSeq.current;
    readCaseInsight(caseId)
      .then(({ data }) => {
        const payload = data.data;
        if (seq !== reqSeq.current || !payload?.exists || !payload.insight) return;
        applyResponse(payload);
      })
// 没有持久化结果属于正常状态，页面仍保留明确的分析按钮。
      .catch(() => {});
  }, [caseId]);

  const hasMain = !!insight && (!!insight.summary || (insight.suggestions?.length ?? 0) > 0);
  const hasDetail = !!insight && (
    (insight.points?.length ?? 0) + (insight.risks?.length ?? 0) + (insight.requirement_basis?.length ?? 0) > 0
  );

  return (
    <div className="case-insight" style={{ margin: '16px 0 0' }}>
      <div className="case-insight-head">
        <Space size={8}>
          <GrokBall emotion={GROK_EMOTION.curious} size={18} lite />
          <b style={{ fontSize: 13 }}>测试建议</b>
          {insight && meta?.cached && <span className="muted" style={{ fontSize: 12 }}>已复用</span>}
          {loading && <GrokBall emotion={GROK_EMOTION.thinking} size={18} lite label="分析中" />}
        </Space>
        <Space size={4}>
          {insight ? (
            <>
              <Button
                size="small"
                disabled={loading}
                icon={loading ? <GrokBall emotion={GROK_EMOTION.thinking} size={14} lite /> : undefined}
                onClick={() => runAnalysis(true)}
              >
                重新分析
              </Button>
              <Button size="small" type="text" onClick={() => setOpen(!open)}>
                {open ? '收起' : '展开'}
              </Button>
            </>
          ) : loading ? null : (
            <Button size="small" type="primary" ghost onClick={() => runAnalysis()}>
              {error ? '分析失败，点击重试' : '生成分析'}
            </Button>
          )}
        </Space>
      </div>
      {open && insight && (
        <div className="case-insight-body">
          {meta?.generated_at && (
            <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
              {meta.cached ? '复用' : '生成'}时间：{meta.generated_at}{meta.generated_by ? `，生成者：${meta.generated_by}` : ''}
            </div>
          )}
          {insight.summary && (
            <div className="case-insight-line">
              <span className="case-insight-label">理解</span>
              <span>{insight.summary}</span>
            </div>
          )}
          {insight.suggestions?.length > 0 && (
            <div className="case-insight-line">
              <span className="case-insight-label">建议</span>
              <ul className="case-insight-list">
                {insight.suggestions.map((suggestion, index) => <li key={index}>{suggestion}</li>)}
              </ul>
            </div>
          )}
          {hasDetail && (
            <a className="case-insight-toggle" onClick={() => setDetailOpen(!detailOpen)}>
              {detailOpen ? '收起详情' : '展开详情'}
            </a>
          )}
          {detailOpen && (
            <>
              {insight.points?.length > 0 && (
                <div className="case-insight-line">
                  <span className="case-insight-label">要点</span>
                  <ul className="case-insight-list">
                    {insight.points.map((point, index) => <li key={index}>{point}</li>)}
                  </ul>
                </div>
              )}
              {insight.risks?.length > 0 && (
                <div className="case-insight-line">
                  <span className="case-insight-label" style={{ color: '#c0392b' }}>风险</span>
                  <ul className="case-insight-list">
                    {insight.risks.map((risk, index) => <li key={index}>{risk}</li>)}
                  </ul>
                </div>
              )}
              {insight.requirement_basis && insight.requirement_basis.length > 0 && (
                <div className="case-insight-line">
                  <span className="case-insight-label">需求依据</span>
                  <ul className="case-insight-list">
                    {insight.requirement_basis.map((item, index) => (
                      <li key={`${item.source_type}-${item.source_id}-${index}`}>
                        <span className="muted" style={{ fontSize: 12 }}>[{item.source_type === 'requirement_point' ? '需求点' : '需求原文'}] {item.title}</span>
                        <BasisExcerpt text={item.excerpt} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
          {!hasMain && !hasDetail && (
            <div className="muted" style={{ fontSize: 12 }}>AI 未返回有效分析，可点击“重新分析”重试</div>
          )}
        </div>
      )}
    </div>
  );
}
