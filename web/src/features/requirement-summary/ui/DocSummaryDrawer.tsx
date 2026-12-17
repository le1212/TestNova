/** 需求文档级 AI 理解摘要抽屉：手动生成（计费）与展示；文档变更后提示待更新。 */
import { useCallback, useEffect, useState } from 'react';
import { App as AntApp, Button, Drawer, Tag } from 'antd';
import { RobotOutlined } from '@ant-design/icons';
import { generateDocSummary, readDocSummary } from '../../../entities/requirement';
import { errorText } from '../../../shared/lib/errorText';

interface DocSummaryContent {
  theme: string;
  background: string;
  terminology: Array<{ term: string; meaning: string }>;
  chapters: Array<{ title: string; summary: string }>;
  rules: string[];
  boundaries: string[];
}

const STATUS_META: Record<string, { label: string; color: string }> = {
  none: { label: '未生成', color: 'default' },
  completed: { label: '最新', color: 'success' },
  stale: { label: '待更新（文档已变更）', color: 'warning' },
  failed: { label: '生成失败', color: 'red' },
};

export default function DocSummaryDrawer({
  open,
  requirementId,
  docName,
  onClose,
}: {
  open: boolean;
  requirementId: number | null;
  docName: string;
  onClose: () => void;
}) {
  const { message } = AntApp.useApp();
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [data, setData] = useState<any>(null);

  const load = useCallback(async () => {
    if (!requirementId) return;
    setLoading(true);
    try {
      const { data: payload } = await readDocSummary(requirementId);
      setData(payload);
    } catch (error: any) {
      /* 全局拦截器已弹错 */
    } finally {
      setLoading(false);
    }
  }, [requirementId, message]);

  useEffect(() => {
    if (open && requirementId) void load();
  }, [open, requirementId, load]);

  const generate = async () => {
    if (!requirementId) return;
    setGenerating(true);
    try {
      const { data: payload } = await generateDocSummary(requirementId);
      setData((prev: any) => ({ ...(prev || {}), ...payload }));
      message.success('理解摘要已生成');
    } catch (error: any) {
      // 409「正在生成中」拦截器弹 error 不够明确，这里降级提示；其余错误全局拦截器已弹
      if (error?.response?.status === 409) message.warning(errorText(error, '正在生成中'));
    } finally {
      setGenerating(false);
    }
  };

  const status: string = data?.status || 'none';
  const meta = STATUS_META[status] || STATUS_META.none;
  const summary: DocSummaryContent | null = data?.summary || null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={560}
      title={`理解摘要 · ${docName}`}
      extra={
        <Button
          type="primary"
          size="small"
          icon={<RobotOutlined />}
          loading={generating}
          onClick={() => void generate()}
        >
          {status === 'none' ? '生成摘要' : '重新生成'}
        </Button>
      }
    >
      {loading ? (
        <div className="muted">加载中…</div>
      ) : (
        <>
          <div style={{ marginBottom: 16 }}>
            <Tag color={meta.color}>{meta.label}</Tag>
            {data?.updated_at && <span className="muted">更新于 {String(data.updated_at).slice(0, 16)}</span>}
          </div>
          {status === 'stale' && (
            <div className="bot-section-tip" style={{ margin: '0 0 12px' }}>
              需求文档在生成摘要后发生过变更，下方内容可能过期；重新生成后将基于最新文档。
            </div>
          )}
          {status === 'none' && (
            <div className="muted" style={{ marginBottom: 12 }}>
              还没有生成过理解摘要。
            </div>
          )}
          {summary && (
            <>
              {summary.theme && (
                <section className="bot-block" style={{ marginTop: 0 }}>
                  <div className="ai-config-group-head"><span className="ai-config-group-title">主题</span></div>
                  <div>{summary.theme}</div>
                </section>
              )}
              {summary.background && (
                <section className="bot-block">
                  <div className="ai-config-group-head"><span className="ai-config-group-title">业务背景</span></div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{summary.background}</div>
                </section>
              )}
              {summary.terminology.length > 0 && (
                <section className="bot-block">
                  <div className="ai-config-group-head"><span className="ai-config-group-title">业务术语</span></div>
                  {summary.terminology.map((item) => (
                    <div key={item.term} style={{ marginBottom: 4 }}>
                      <strong>{item.term}</strong>
                      <span className="muted"> — {item.meaning}</span>
                    </div>
                  ))}
                </section>
              )}
              {summary.rules.length > 0 && (
                <section className="bot-block">
                  <div className="ai-config-group-head"><span className="ai-config-group-title">业务规则</span></div>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {summary.rules.map((rule) => <li key={rule} style={{ marginBottom: 4 }}>{rule}</li>)}
                  </ul>
                </section>
              )}
              {summary.boundaries.length > 0 && (
                <section className="bot-block">
                  <div className="ai-config-group-head"><span className="ai-config-group-title">边界（明确不做）</span></div>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {summary.boundaries.map((item) => <li key={item} style={{ marginBottom: 4 }}>{item}</li>)}
                  </ul>
                </section>
              )}
              {summary.chapters.length > 0 && (
                <section className="bot-block">
                  <div className="ai-config-group-head"><span className="ai-config-group-title">章节理解</span></div>
                  {summary.chapters.map((chapter) => (
                    <div key={chapter.title} style={{ marginBottom: 8 }}>
                      <strong>{chapter.title}</strong>
                      <div className="muted">{chapter.summary}</div>
                    </div>
                  ))}
                </section>
              )}
              <div className="bot-section-tip" style={{ marginTop: 16 }}>
                摘要是测试点提取与用例生成的统一理解口径（加速层）；需求点与人工确认仍是最终事实源。
              </div>
            </>
          )}
        </>
      )}
    </Drawer>
  );
}
