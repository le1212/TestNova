/** 需求原文阅读器：目录树 + 全文检索 + 需求点覆盖联动 + 阅读进度。 */
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Button, Drawer } from 'antd';
import type { InputRef } from 'antd';
import { triggerDownload } from '../../../shared/api/client';
import { copyText } from '../../../shared/lib/clipboard';
import { can } from '../../../shared/lib/permissions';
import { useStore } from '../../../entities/session';
import { useAttachmentUpload } from '../../../shared/lib/useAttachmentUpload';

import type { RequirementAnnotation, RequirementDocument, RequirementPoint } from '../../../entities/requirement';
import type { ReaderSection } from '../../../entities/requirement';
import { useReaderDocument, type ReaderSectionModel } from '../model/useReaderDocument';
import { useReaderScroll } from '../model/useReaderScroll';
import { useReaderAnnotations } from '../model/useReaderAnnotations';
import { AnnotationPanel } from './AnnotationPanel';
import { SelectionBar } from './SelectionBar';
import { SELBAR_BOX } from './annotationConstants';
import { ReaderHeader } from './ReaderHeader';
import { ReaderToc } from './ReaderToc';
import { ReaderDocument } from './ReaderDocument';

/** 打开后定位的等待时长：必须等 Drawer 动画结束、章节布局稳定，否则偏移量按动画中的布局计算。 */
const FONT_SIZES = { sm: 13, md: 14, lg: 16 } as const;
type FontSizeKey = keyof typeof FONT_SIZES;
/** 选区锚点：章节 + 字符区间 + 引用与前后文（漂移兜底）+ 悬浮工具条位置 */
interface SelectionAnchor {
  sectionId: string;
  sectionTitle: string;
  quote: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
  x: number;
  y: number;
}

/**
 * 标题序号：一、/（二）/ 1.1 / 第 3 步 / 1、。
 * 章节标题保留原文序号（「一、登录」），需求点标题通常不带序号（「登录」），
 * 两侧都去掉序号后才能对齐；序号必须带分隔符或量词，避免「7 天无理由退货」被截断。
 * 量词按整词匹配（部分 / 阶段 / 章节 是多字词）——拆成单字类会只吃掉「部」，
 * 把「第一部分 登录」削成「分登录」，反而对不上「登录」这个需求点。
 */
type AnnotationUploadStore = ReturnType<typeof useAttachmentUpload>;

interface RequirementReaderProps {
  open: boolean;
  doc: RequirementDocument | null;
  points: RequirementPoint[];
  /** 打开时定位到的需求点（按标题匹配章节） */
  focusPointId?: number | null;
  /** 打开时定位到的章节 id（来自章节链接） */
  focusSectionId?: string | null;
  /** 打开时定位并展开的批注 id（来自通知深链） */
  focusAnnotationId?: number | null;
  onClose: () => void;
  onOpenPoint: (_point: RequirementPoint) => void;
  /** 文档暂无原文时的补充入口：无原文的阅读器没有可用内容，需要给出明确的下一步 */
  onSupplyRaw?: () => void;
  /** 文档暂无原文但有需求点时的生成入口：基于需求点合成可阅读原文（每个需求点一节） */
  onGenerateRaw?: () => void;
  /** 生成进行中：生成按钮转加载态，补充按钮暂禁避免并发写入 */
  generatingRaw?: boolean;
}

function RequirementReader({ open, doc, points, focusPointId, focusSectionId, focusAnnotationId, onClose, onOpenPoint, onSupplyRaw, onGenerateRaw, generatingRaw }: RequirementReaderProps) {
  const { message, modal } = AntApp.useApp();
  const currentUser = useStore((state) => state.user);
  const project = useStore((state) => state.project);
  const scrollRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const tocRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<InputRef | null>(null);

  /** Drawer 内容晚于 effect 挂载，统一用 rAF 重试解析滚动容器 */

  const [query, setQuery] = useState('');
  const [tocOpen, setTocOpen] = useState(true);
  const [panelOpen, setPanelOpen] = useState(true);
  const [uncoveredOnly, setUncoveredOnly] = useState(false);
  const [notesOnly, setNotesOnly] = useState(false);
  const [hitsOnly, setHitsOnly] = useState(false);
  const [fontSize, setFontSize] = useState<FontSizeKey>('md');
  /** 阅读进度条不走 React state：滚动期间百分比逐帧变化，走 state 会整树重渲染（回顶卡顿根因之一） */
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  /** 检索防抖：按键时不在全量文档上重建匹配与高亮 */
  /** 原文批注：划重点与选中评论 */
  const stateByIdRef = useRef<Map<string, ReaderSectionModel>>(new Map());
  const annState = useReaderAnnotations({
    open, doc, currentUser, project, contentRef, getStateById: () => stateByIdRef.current, message, modal, focusAnnotationId, setPanelOpen,
  });
  const {
    annotations, activeAnnotation, setActiveAnnotation, noteComments,
    replyText, setReplyText, replySending, replyTo, setReplyTo,
    setMentionQuery, mentionIndex, replyRef, noteDraft, setNoteDraft,
    panelTab, setPanelTab, noteColor, setNoteColor, composing, setComposing, selectionBar,
    noteFiles, replyFiles, dragTarget, selbarRef, selbarHeight, setSelbarHeight,
    captureSelection, clearSelection, stagedIds,
    stageImageFiles, dropHandlers, syncMentionQuery, mentionCandidates, pickMention,
    replyMentionKeys, openAnnotation, createAnnotation, updateAnnotation, deleteAnnotation, sendNoteReply,
  } = annState;

  const annotationsBySection = useMemo(() => {
    const map = new Map<string, RequirementAnnotation[]>();
    for (const item of annotations) {
      const list = map.get(item.section_id) || [];
      list.push(item);
      map.set(item.section_id, list);
    }
    return map;
  }, [annotations]);

  const docState = useReaderDocument({
    doc, points, open, query, uncoveredOnly, hitsOnly, notesOnly, annotationsBySection,
  });
  const { lead, model, indexById, stateById, uncoveredCount, unmappedPointCount, debouncedQuery, matchCounts, totalHits, protoLinksBySection, docLevelProtoLinks, tocItems } = docState;
  stateByIdRef.current = stateById;

  const scrollState = useReaderScroll({
    open, doc, model, indexById, stateById, points, focusPointId, focusSectionId, message,
    fontSize, tocOpen, tocRef, contentRef, annotationsBySection, debouncedQuery, matchCounts,
    scrollRef, searchRef, progressBarRef,
  });
  const { activeId, setActiveId, hitIndex, setHitIndex, jumpTo, gotoHit } = scrollState;

  const sectionAnnotations = activeId ? annotationsBySection.get(activeId) || [] : [];
  const canManageNote = Boolean(activeAnnotation) && (
    can(currentUser, project, 'annotation.write') || (activeAnnotation?.user_id != null && activeAnnotation.user_id === currentUser?.id)
  );


  /* ---------- 原型画板：绑定数据与章节映射（置于 tocItems 之前：目录角标依赖它） ---------- */
  const activeSection = activeId ? stateById.get(activeId) || null : null;

  /* ---------- 原文批注：加载、选区锚点、增删改 ---------- */
  const copyAnchor = async (section: ReaderSection) => {
    if (!doc?.id) return;
    const url = `${location.origin}/requirements?requirement_id=${doc.id}&raw=1&section=${section.id}`;
    await copyText(url);
    message.success('已复制章节链接');
  };

  const exportSection = (section: ReaderSection) => {
    const markdown = `${'#'.repeat(section.level)} ${section.title}\n\n${section.body}\n`;
    triggerDownload(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), `${doc?.name || '需求'}-${section.title.slice(0, 40)}.md`);
  };

  /** 文档自带目录的锚点（#1-登录与注册）→ 章节 id：按 GitHub slug 规则（小写、去标点、空格转 -）比对标题，
   *  比不中再退回按链接文本匹配标题包含关系。 */
  const resolveAnchorSection = (anchor: HTMLAnchorElement): string | null => {
    const slug = decodeURIComponent(anchor.getAttribute('href') || '').replace(/^#/, '').trim();
    if (!slug) return null;
    const slugify = (title: string) => title.toLowerCase().trim().replace(/[.!?,;:()"（）【】《》[{\}'"/\\|@#$%^&*+_=～、。·—–]/g, '').replace(/\s+/g, '-');
    const bySlug = model.find((section) => slugify(section.title) === slug);
    if (bySlug) return bySlug.id;
    const text = (anchor.textContent || '').trim();
    return model.find((section) => text && section.title.includes(text))?.id ?? null;
  };

  const selbarBox = composing
    ? { ...SELBAR_BOX.composer, height: selbarHeight || SELBAR_BOX.composer.height }
    : SELBAR_BOX.bar;

  // 气泡里的图片缩略条会换行，实际高度随内容变：渲染后量一次，把「落在选区上方」的偏移顶上去
  useLayoutEffect(() => {
    if (!selectionBar || !composing) return;
    const next = selbarRef.current?.offsetHeight || 0;
    setSelbarHeight((prev) => (prev === next ? prev : next));
  }, [selectionBar, composing, noteDraft, noteFiles.items]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      placement="right"
      width="100%"
      closable={false}
      destroyOnHidden
      className="req-reader-drawer"
      styles={{ body: { padding: 0, overflow: 'hidden' } }}
    >
      <div className="req-reader">
        <ReaderHeader
          docName={doc?.name || '需求原文'}
          sectionCount={model.length}
          coveredCount={model.filter((s) => s.state === 'covered').length}
          matchedCount={model.filter((s) => s.matched.length).length}
          unmappedPointCount={unmappedPointCount}
          searchRef={searchRef}
          query={query}
          setQuery={setQuery}
          setHitIndex={setHitIndex}
          setHitsOnly={setHitsOnly}
          debouncedQuery={debouncedQuery}
          totalHits={totalHits}
          hitIndex={hitIndex}
          gotoHit={gotoHit}
          hitsOnly={hitsOnly}
          fontSize={fontSize}
          setFontSize={setFontSize}
          tocOpen={tocOpen}
          setTocOpen={setTocOpen}
          scrollRef={scrollRef}
          progressBarRef={progressBarRef}
          onClose={onClose}
        />


      <div className="req-reader-body">
        <ReaderToc
          tocRef={tocRef}
          tocOpen={tocOpen}
          uncoveredOnly={uncoveredOnly}
          setUncoveredOnly={setUncoveredOnly}
          uncoveredCount={uncoveredCount}
          notesOnly={notesOnly}
          setNotesOnly={setNotesOnly}
          annotationsCount={annotations.length}
          tocItems={tocItems}
          activeId={activeId}
          jumpTo={jumpTo}
        />
        <ReaderDocument
          scrollRef={scrollRef}
          contentRef={contentRef}
          fontSize={fontSize}
          doc={doc}
          lead={lead}
          model={model}
          docLevelProtoLinks={docLevelProtoLinks}
          protoLinksBySection={protoLinksBySection}
          annotations={annotations}
          captureSelection={captureSelection}
          openAnnotation={openAnnotation}
          resolveAnchorSection={resolveAnchorSection}
          jumpTo={jumpTo}
          setActiveId={setActiveId}
          copyAnchor={copyAnchor}
          exportSection={exportSection}
          message={message}
          onGenerateRaw={onGenerateRaw}
          onSupplyRaw={onSupplyRaw}
          generatingRaw={generatingRaw}
        />
        {panelOpen && (
          <AnnotationPanel
            panelTab={panelTab}
            setPanelTab={setPanelTab}
            annotations={annotations}
            activeAnnotation={activeAnnotation}
            setActiveAnnotation={setActiveAnnotation}
            setPanelOpen={setPanelOpen}
            activeSection={activeSection}
            activeId={activeId}
            sectionAnnotations={sectionAnnotations}
            onOpenPoint={onOpenPoint}
            canManageNote={canManageNote}
            updateAnnotation={updateAnnotation}
            deleteAnnotation={deleteAnnotation}
            noteComments={noteComments}
            replyTo={replyTo}
            setReplyTo={setReplyTo}
            replyText={replyText}
            setReplyText={setReplyText}
            replyRef={replyRef}
            replySending={replySending}
            replyFiles={replyFiles}
            dragTarget={dragTarget}
            syncMentionQuery={syncMentionQuery}
            replyMentionKeys={replyMentionKeys}
            pickMention={pickMention}
            mentionCandidates={mentionCandidates}
            mentionIndex={mentionIndex}
            stageImageFiles={stageImageFiles}
            stagedIds={stagedIds}
            sendNoteReply={sendNoteReply}
            openAnnotation={openAnnotation}
            message={message}
            dropHandlers={dropHandlers}
            clearMention={() => setMentionQuery(null)}
          />
        )}
        {!panelOpen && (
          <Button className="req-reader-panel-toggle" size="small" onClick={() => setPanelOpen(true)}>批注 {annotations.length}</Button>
        )}

        <SelectionBar
          selectionBar={selectionBar}
          composing={composing}
          setComposing={setComposing}
          selbarBox={selbarBox}
          selbarRef={selbarRef}
          dragTarget={dragTarget}
          dropHandlers={dropHandlers}
          noteFiles={noteFiles}
          noteDraft={noteDraft}
          setNoteDraft={setNoteDraft}
          stageImageFiles={stageImageFiles}
          noteColor={noteColor}
          setNoteColor={setNoteColor}
          clearSelection={clearSelection}
          createAnnotation={createAnnotation}
        />
      </div>
      </div>
    </Drawer>
  );
}

export default memo(RequirementReader);
