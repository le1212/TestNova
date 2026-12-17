/** 需求阅读器：正文滚动区与章节渲染。 */
import { Button, Empty, Tag, Tooltip } from 'antd';
import { DownloadOutlined, FileTextOutlined, LinkOutlined } from '@ant-design/icons';
import { ScrollTopFab } from '../../../shared/ui';
import { ReaderProtoStrip, SectionBody } from './readerParts';
import type { RequirementAnnotation, RequirementDocument, RequirementPoint } from '../../../entities/requirement';
import type { ReaderProtoLink } from '../api/reader';

type SectionModel = {
  id: string;
  title: string;
  level: number;
  body: string;
  depth: number;
  state: 'unmapped' | 'uncovered' | 'partial' | 'covered';
  coveredCount: number;
  matched: RequirementPoint[];
  parentId?: string | null;
};

export function ReaderDocument(props: {
  scrollRef: any;
  contentRef: any;
  fontSize: 'sm' | 'md' | 'lg';
  doc: RequirementDocument | null;
  lead: string;
  model: SectionModel[];
  docLevelProtoLinks: ReaderProtoLink[];
  protoLinksBySection: Map<string, ReaderProtoLink[]>;
  annotations: RequirementAnnotation[];
  captureSelection: () => void;
  openAnnotation: (_annotation: RequirementAnnotation) => Promise<void> | void;
  resolveAnchorSection: (_anchor: HTMLAnchorElement) => string | null;
  jumpTo: (_sectionId: string) => void;
  setActiveId: (_id: string) => void;
  copyAnchor: (_section: any) => Promise<void> | void;
  exportSection: (_section: any) => void;
  message: { warning: (_text: string) => void };
  onGenerateRaw?: () => void;
  onSupplyRaw?: () => void;
  generatingRaw?: boolean;
}) {
  const {
    scrollRef, contentRef, fontSize, doc, lead, model, docLevelProtoLinks, protoLinksBySection,
    annotations, captureSelection, openAnnotation, resolveAnchorSection, jumpTo, setActiveId,
    copyAnchor, exportSection, message, onGenerateRaw, onSupplyRaw, generatingRaw,
  } = props;

  return (
    <div className="req-reader-scroll-wrap">
      <main className="req-reader-scroll" ref={(node) => { scrollRef.current = node; }}>
        <div
          className={`req-reader-doc req-doc is-size-${fontSize}${doc?.raw_content ? '' : ' is-raw-empty'}`}
          ref={contentRef}
          onMouseUp={captureSelection}
          onKeyUp={(event) => { if (event.shiftKey) captureSelection(); }}
          onClick={(event) => {
            const mark = (event.target as HTMLElement).closest<HTMLElement>('mark.req-reader-note');
            if (mark?.dataset.noteId) {
              const annotation = annotations.find((item) => item.id === Number(mark.dataset.noteId));
              if (annotation) void openAnnotation(annotation);
              return;
            }
            // 文档自带的目录/交叉引用（#开头的锚点）：映射到章节滚动，而不是当外链开新标签页
            const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]');
            if (!anchor) return;
            event.preventDefault();
            const target = resolveAnchorSection(anchor);
            if (target) jumpTo(target);
            else message.warning('未在文档中找到对应章节');
          }}
        >
          {!doc?.raw_content ? (
            <Empty className="req-reader-raw-empty" description="该需求文档暂无原文">
              {(onGenerateRaw || onSupplyRaw) && (
                <div className="req-reader-raw-actions">
                  {onGenerateRaw && (
                    <Button type="primary" icon={<FileTextOutlined />} loading={generatingRaw} onClick={onGenerateRaw}>
                      从需求点生成原文
                    </Button>
                  )}
                  {onSupplyRaw && (
                    <Button icon={<FileTextOutlined />} disabled={generatingRaw} onClick={onSupplyRaw}>手动补充原文</Button>
                  )}
                </div>
              )}
              <span className="req-reader-raw-hint">
                {onGenerateRaw
                  ? '基于当前文档的需求点生成，每个需求点一个章节，生成后可检索、批注并联动覆盖状态'
                  : '补充原文后即可使用章节目录、全文检索、覆盖联动与批注'}
              </span>
            </Empty>
          ) : (
            <>
              {!!docLevelProtoLinks.length && <ReaderProtoStrip links={docLevelProtoLinks} />}
              {lead && <SectionBody markdown={lead} />}
              {model.map((section) => {
                const sectionProtoLinks = protoLinksBySection.get(section.id);
                return (
                  <section className="req-reader-section" id={`req-sec-${section.id}`} key={section.id}>
                    <div className="req-reader-section-head">
                      {(() => {
                        const Heading = `h${Math.min(section.level, 4)}` as 'h1' | 'h2' | 'h3' | 'h4';
                        return (
                          <Heading className="req-reader-heading" onClick={() => setActiveId(section.id)}>
                            {section.title}
                          </Heading>
                        );
                      })()}
                      <div className="req-reader-section-actions">
                        {section.matched.length > 0 && (
                          <Tag className={`req-reader-coverage is-${section.state}`}>
                            {section.state === 'covered' ? `已覆盖 ${section.coveredCount}` : section.state === 'partial' ? `部分覆盖 ${section.coveredCount}/${section.matched.length}` : '未覆盖'}
                          </Tag>
                        )}
                        <Tooltip title="复制章节链接"><Button size="small" type="text" icon={<LinkOutlined />} onClick={() => void copyAnchor(section)} aria-label="复制章节链接" /></Tooltip>
                        <Tooltip title="导出本章 Markdown"><Button size="small" type="text" icon={<DownloadOutlined />} onClick={() => exportSection(section)} aria-label="导出本章" /></Tooltip>
                      </div>
                    </div>
                    {sectionProtoLinks && <ReaderProtoStrip links={sectionProtoLinks} />}
                    {section.body && <SectionBody markdown={section.body} />}
                  </section>
                );
              })}
            </>
          )}
        </div>
      </main>
      <ScrollTopFab scrollerRef={scrollRef} />
    </div>
  );
}
