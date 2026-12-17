/** 缺陷详情的 AI 总结标签页：首次生成后固化沿用，仅手动重新生成，避免重复消耗 token。 */
import { useEffect, useState } from 'react';
import { App as AntApp, Button, Descriptions, Popconfirm, Space, Spin } from 'antd';
import { RedoOutlined, ThunderboltOutlined } from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { readDefectSummary, runDefectSummary } from '../api/insightClient';
import { GrokBall, GROK_EMOTION, WorkspaceSection } from '../../../shared/ui';

interface SummarySections {
  overview?: string;
  impact?: string;
  cause?: string;
  verifications?: string[];
}

interface SummaryData {
  sections?: SummarySections | null;
  /** 旧版缓存的 Markdown 正文，仅作降级展示 */
  summary?: string | null;
  model?: string;
  created_at?: string;
  creator_name?: string | null;
  generating?: boolean;
}

export default function DefectAiSummary({ defectId }: { defectId: number }) {
  const { message } = AntApp.useApp();
  const [data, setData] = useState<SummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);

  useEffect(() => {
    let current = true;
    setLoading(true);
    readDefectSummary(defectId)
      .then((data) => { if (current) setData(data as SummaryData); })
      .catch(() => { if (current) message.error('AI 总结加载失败'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [defectId]);

  const generate = async () => {
    setGenerating(true);
    try {
      const next = await runDefectSummary(defectId);
      setData(next as SummaryData);
      message.success('AI 总结已生成');
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setGenerating(false);
    }
  };

  if (loading) return <div className="defect-ai-summary-loading"><Spin /></div>;

  if (!data?.sections && !data?.summary) {
    return (
      <WorkspaceSection
        extra={<Button size="small" icon={<ThunderboltOutlined />} loading={generating} onClick={() => void generate()}>生成总结</Button>}
      >
        <div className="defect-ai-summary-empty">
          <GrokBall emotion={generating ? GROK_EMOTION.thinking : GROK_EMOTION.curious} size={20} lite />
          <span>{generating ? '正在生成总结…' : '暂无 AI 总结'}</span>
        </div>
      </WorkspaceSection>
    );
  }

  const sections = data.sections;
  const sectionItems: any[] = [];
  if (sections) {
    if (sections.overview) sectionItems.push({ key: 'overview', label: '缺陷概述', children: <span>{sections.overview}</span>, span: 2 });
    if (sections.impact) sectionItems.push({ key: 'impact', label: '影响与严重性', children: <span>{sections.impact}</span> });
    if (sections.cause) sectionItems.push({ key: 'cause', label: '可能原因', children: <span>{sections.cause}</span> });
    if (sections.verifications?.length) {
      sectionItems.push({
        key: 'verifications', label: '建议验证点', span: 2,
        children: <ol className="defect-ai-summary-points">{sections.verifications.map((point, index) => <li key={index}>{point}</li>)}</ol>,
      });
    }
  }

  return (
    <WorkspaceSection
      extra={(
        <Space size={12}>
          {data.created_at && <span className="muted">{data.creator_name ? `${data.creator_name} · ` : ''}生成于 {data.created_at}</span>}
          <Popconfirm title="重新生成将覆盖当前总结，并消耗一次 AI 调用" okText="重新生成" cancelText="取消" onConfirm={() => void generate()}>
            <Button size="small" icon={<RedoOutlined />} loading={generating}>重新生成</Button>
          </Popconfirm>
        </Space>
      )}
    >
      <div className="defect-ai-summary-body">
        {sectionItems.length > 0
          ? <Descriptions className="defect-ai-summary-descriptions" column={2} bordered size="small" items={sectionItems} />
          : <ReactMarkdown remarkPlugins={[remarkGfm]}>{data.summary || ''}</ReactMarkdown>}
      </div>
    </WorkspaceSection>
  );
}
