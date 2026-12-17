/** 需求阅读器：左侧章节目录与覆盖/批注过滤。 */
import { Button } from 'antd';
import { TocRow } from './readerParts';
import type { RequirementPoint } from '../../../entities/requirement';

export function ReaderToc(props: {
  tocRef: any;
  tocOpen: boolean;
  uncoveredOnly: boolean;
  setUncoveredOnly: (_updater: (_value: boolean) => boolean) => void;
  uncoveredCount: number;
  notesOnly: boolean;
  setNotesOnly: (_updater: (_value: boolean) => boolean) => void;
  annotationsCount: number;
  tocItems: Array<{
    section: {
      id: string; title: string; depth: number; state: 'unmapped' | 'uncovered' | 'partial' | 'covered';
      coveredCount: number; matched: RequirementPoint[];
    };
    breadcrumb: string;
    hitCount: number;
    notesCount: number;
    boardsCount: number;
  }>;
  activeId: string | null;
  jumpTo: (_sectionId: string) => void;
}) {
  const { tocRef, tocOpen, uncoveredOnly, setUncoveredOnly, uncoveredCount, notesOnly, setNotesOnly, annotationsCount, tocItems, activeId, jumpTo } = props;
  if (!tocOpen) return null;
  return (
    <aside className="req-reader-toc" ref={tocRef}>
      <div className="req-reader-toc-head">
        <span>目录</span>
        <span className="req-reader-toc-filters">
          <Button
            size="small"
            type={uncoveredOnly ? 'primary' : 'text'}
            danger={uncoveredOnly}
            onClick={() => setUncoveredOnly((value) => !value)}
            disabled={!uncoveredCount && !uncoveredOnly}
            title="只看存在未覆盖需求点的章节"
          >
            只看未覆盖{uncoveredCount ? ` ${uncoveredCount}` : ''}
          </Button>
          <Button
            size="small"
            type={notesOnly ? 'primary' : 'text'}
            onClick={() => setNotesOnly((value) => !value)}
            disabled={!annotationsCount && !notesOnly}
            title="只看有批注的章节"
          >
            只看批注{annotationsCount ? ` ${annotationsCount}` : ''}
          </Button>
        </span>
      </div>
      <div className="req-reader-toc-list">
        {!tocItems.length && <div className="req-reader-empty-note">{uncoveredOnly ? '没有未覆盖的章节' : '未解析到标题结构'}</div>}
        {tocItems.map(({ section, breadcrumb, hitCount, notesCount, boardsCount }) => (
          <TocRow
            key={section.id}
            sectionId={section.id}
            title={section.title}
            depth={section.depth}
            state={section.state}
            active={activeId === section.id}
            hitCount={hitCount}
            notesCount={notesCount}
            covered={section.coveredCount}
            matched={section.matched.length}
            breadcrumb={breadcrumb}
            boardsCount={boardsCount}
            onJump={jumpTo}
          />
        ))}
      </div>
    </aside>
  );
}
