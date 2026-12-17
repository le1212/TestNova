/** AI 分析分区的主显/详情分层渲染，需求点抽屉与导图弹窗共用。 */
import { useState } from 'react';

export interface AiSection {
  title: string;
  values: string[];
}

export default function AiSections({ sections, primaryCount = 2 }: { sections: AiSection[]; primaryCount?: number }) {
  const [detailOpen, setDetailOpen] = useState(false);
  const nonEmpty = sections.filter((section) => section.values.length > 0);
  if (!nonEmpty.length) return null;
  const primary = nonEmpty.slice(0, primaryCount);
  const detail = nonEmpty.slice(primaryCount);
  const renderSection = (section: AiSection) => (
    <div key={section.title} style={{ marginBottom: 8 }}>
      <b style={{ fontSize: 12 }}>{section.title}</b>
      {section.values.map((value, index) => <div key={index}>· {value}</div>)}
    </div>
  );
  return (
    <div style={{ fontSize: 13, lineHeight: 1.8 }}>
      {primary.map(renderSection)}
      {detail.length > 0 && (
        <a className="ai-sections-toggle" onClick={() => setDetailOpen(!detailOpen)}>
          {detailOpen ? '收起详情' : '展开详情'}
        </a>
      )}
      {detailOpen && detail.map(renderSection)}
    </div>
  );
}
