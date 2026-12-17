/** 需求阅读器批注：状态、选区锚点、增删改、留言与 @ 联想。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntApp } from 'antd';
import type { InputRef } from 'antd';
import { createAnnotation as createAnnotationRequest, createAnnotationComment, deleteAnnotation as deleteAnnotationRequest, deleteAnnotationAttachment, readAnnotationComments, readAnnotations, readCollaborationMembers, updateAnnotation as updateAnnotationRequest } from '../api/reader';
import { openDangerConfirm } from '../../../shared/ui';
import { useAttachmentUpload } from '../../../shared/lib/useAttachmentUpload';
import type { AnnotationColor, AnnotationComment, RequirementAnnotation, RequirementDocument } from '../../../entities/requirement';
import type { ReaderSectionModel } from './useReaderDocument';

const ANNOTATION_UPLOAD_URL = '/requirements/annotation-attachments';
type AnnotationUploadStore = ReturnType<typeof useAttachmentUpload>;
type SelectionAnchor = { sectionId: string; sectionTitle: string; quote: string; prefix: string; suffix: string; start: number; end: number; x: number; y: number };

export function useReaderAnnotations(input: {
  open: boolean;
  doc: RequirementDocument | null;
  currentUser: any;
  project: any;
  contentRef: any;
  getStateById: () => Map<string, ReaderSectionModel>;
  message: any;
  modal: any;
  focusAnnotationId?: number | null;
  setPanelOpen: (_open: boolean) => void;
}) {
  const { open, doc, currentUser, project, contentRef, getStateById, message, modal, focusAnnotationId, setPanelOpen } = input;
  const [annotations, setAnnotations] = useState<RequirementAnnotation[]>([]);
  const [panelTab, setPanelTab] = useState<'points' | 'notes'>('points');
  const [activeAnnotation, setActiveAnnotation] = useState<RequirementAnnotation | null>(null);
  const [noteComments, setNoteComments] = useState<AnnotationComment[]>([]);
  const [replyText, setReplyText] = useState('');
  const [replySending, setReplySending] = useState(false);
  /** 引用回复与 @联想：replyTo 决定发送时携带 reply_to_id，mentionQuery 是当前正在输入的 @记号 */
  const [replyTo, setReplyTo] = useState<{ id: number; author: string; content: string } | null>(null);
  const [members, setMembers] = useState<Array<{ id: number; username: string; display_name: string }>>([]);
  const [mentionQuery, setMentionQuery] = useState<{ start: number; token: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const replyRef = useRef<InputRef | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteColor, setNoteColor] = useState<AnnotationColor>('yellow');
  const [composing, setComposing] = useState(false);
  const [selectionBar, setSelectionBar] = useState<SelectionAnchor | null>(null);
  /** 批注与留言各自一份暂存图片；批注的随选区取消丢弃，留言的随线程切换丢弃 */
  const noteFiles = useAttachmentUpload({ url: ANNOTATION_UPLOAD_URL, onError: (error) => message.error(error?.message || '图片上传失败') });
  const replyFiles = useAttachmentUpload({ url: ANNOTATION_UPLOAD_URL, onError: (error) => message.error(error?.message || '图片上传失败') });
  const [dragTarget, setDragTarget] = useState<'note' | 'reply' | null>(null);
  const selbarRef = useRef<HTMLDivElement | null>(null);
  const [selbarHeight, setSelbarHeight] = useState(0);
  /** 已随批注/留言落库的附件 id：store 清空是异步的，丢弃时要靠它跳过这些行 */
  const claimedIdsRef = useRef<Set<number>>(new Set());
  const loadAnnotations = useCallback(async () => {
    if (!doc?.id) {
      setAnnotations([]);
      return;
    }
    const { data } = await readAnnotations(doc.id);
    setAnnotations(data);
  }, [doc?.id]);

  useEffect(() => {
    setActiveAnnotation(null);
    void loadAnnotations();
  }, [loadAnnotations]);

  /** 读取当前选区：仅接受落在同一章节内的非空选择 */
  const captureSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) {
      setSelectionBar(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const content = contentRef.current;
    if (!content || !content.contains(range.commonAncestorContainer)) return;
    const elementOf = (node: Node) => (node.nodeType === Node.TEXT_NODE ? node.parentElement : node as HTMLElement)?.closest('.req-reader-section') as HTMLElement | null;
    const startSection = elementOf(range.startContainer);
    const endSection = elementOf(range.endContainer);
    const quote = selection.toString().trim();
    if (!startSection || startSection !== endSection || !quote) {
      setSelectionBar(null);
      return;
    }
    const sectionId = startSection.id.replace('req-sec-', '');
    const before = document.createRange();
    before.selectNodeContents(startSection);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length;
    const rawText = startSection.textContent || '';
    const rect = range.getBoundingClientRect();
    setSelectionBar({
      sectionId,
      sectionTitle: getStateById().get(sectionId)?.title || '',
      quote,
      prefix: rawText.slice(Math.max(0, start - 12), start),
      suffix: rawText.slice(start + quote.length, start + quote.length + 12),
      start,
      end: start + quote.length,
      x: rect.left + rect.width / 2,
      y: rect.top,
    });
  };

  const clearSelection = () => {
    setSelectionBar(null);
    setComposing(false);
    setNoteDraft('');
    setDragTarget(null);
    discardStaged(noteFiles);
    window.getSelection()?.removeAllRanges();
  };

  /** 暂存图片回填成请求体里的 id 列表（只算已上传完成的）。 */
  const stagedIds = (store: AnnotationUploadStore) => store.items.filter((item) => item.status === 'done' && item.id).map((item) => item.id as number);
  const hasUploading = (store: AnnotationUploadStore) => store.items.some((item) => item.status === 'uploading');

  /** 丢弃暂存图片：已上传完成的调服务端删除，未完成的仅中止；漏删的孤儿由 24 小时清理兜底。
   *  已随批注/留言落库的 id 必须跳过——clear() 是异步的，store.items 还是旧列表，误删会吃 409 并弹全局报错。 */
  function discardStaged(store: AnnotationUploadStore) {
    for (const item of store.items) {
      if (claimedIdsRef.current.has(item.id as number)) continue;
      if (item.status === 'done' && item.id) void deleteAnnotationAttachment(item.id).catch(() => undefined);
      store.remove(item.uid);
    }
    store.clear();
  }

  /** 粘贴 / 拖拽进来的图片统一从这走：非图片文件直接提示。 */
  const stageImageFiles = (files: File[], store: AnnotationUploadStore) => {
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (files.length > images.length) message.warning('批注仅支持图片，其他文件已忽略');
    images.forEach((file) => store.upload(file));
  };

  const dropHandlers = (target: 'note' | 'reply', store: AnnotationUploadStore) => ({
    onDragOver: (event: import('react').DragEvent) => {
      if (![...event.dataTransfer.types].includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDragTarget(target);
    },
    onDragLeave: (event: import('react').DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragTarget((prev) => (prev === target ? null : prev));
    },
    onDrop: (event: import('react').DragEvent) => {
      setDragTarget(null);
      if (![...event.dataTransfer.types].includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      stageImageFiles([...event.dataTransfer.files], store);
    },
  });

  /* ---------- 留言的 @ 联想 ---------- */
  useEffect(() => {
    if (!open || !doc?.project_id) return;
    readCollaborationMembers(doc.project_id)
      .then(({ data }) => setMembers(data))
      .catch(() => undefined);
  }, [open, doc?.project_id]);

  /** 光标前的 @记号（无 token 也算，刚敲下 @ 就要联想） */
  const syncMentionQuery = (value: string, caret: number | null) => {
    const before = value.slice(0, caret ?? value.length);
    const match = /@([\w\u4e00-\u9fa5-]*)$/.exec(before);
    setMentionQuery(match ? { start: match.index, token: match[1] } : null);
    setMentionIndex(0);
  };

  const mentionCandidates = mentionQuery
    ? members
      .filter((member) => {
        const token = mentionQuery.token.toLowerCase();
        return !token || member.username.toLowerCase().includes(token) || member.display_name.toLowerCase().includes(token);
      })
      .slice(0, 6)
    : [];

  const pickMention = (member: { username: string }) => {
    if (!mentionQuery) return;
    const caret = mentionQuery.start + 1 + mentionQuery.token.length;
    setReplyText(`${replyText.slice(0, mentionQuery.start)}@${member.username} ${replyText.slice(caret)}`);
    setMentionQuery(null);
    window.setTimeout(() => replyRef.current?.focus({ cursor: 'end' }), 0);
  };

  const replyMentionKeys = (event: import('react').KeyboardEvent<HTMLTextAreaElement>) => {
    if (!mentionCandidates.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setMentionIndex((index) => (index + 1) % mentionCandidates.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setMentionIndex((index) => (index - 1 + mentionCandidates.length) % mentionCandidates.length);
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      pickMention(mentionCandidates[mentionIndex]);
    } else if (event.key === 'Escape') {
      setMentionQuery(null);
    }
  };

  const openAnnotation = async (annotation: RequirementAnnotation) => {
    setActiveAnnotation(annotation);
    setPanelOpen(true);
    setPanelTab('notes');
    // 留言暂存图片属于当前线程：切走时丢弃，避免图片落到别的批注上
    discardStaged(replyFiles);
    const { data } = await readAnnotationComments(annotation.id);
    setNoteComments(data);
  };

  // 通知深链：批注数据加载完成后打开对应批注面板；同一 id 只消费一次，关闭阅读器后可再次进入
  const focusedAnnotationRef = useRef<number | null>(null);
  useEffect(() => {
    if (!open) {
      focusedAnnotationRef.current = null;
      return;
    }
    if (!focusAnnotationId || focusedAnnotationRef.current === focusAnnotationId) return;
    const target = annotations.find((item) => item.id === focusAnnotationId);
    if (!target) return;
    focusedAnnotationRef.current = focusAnnotationId;
    void openAnnotation(target);
    // openAnnotation 仅操作面板状态，不需要进入依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, focusAnnotationId, annotations]);

  const createAnnotation = async (color: AnnotationColor, note: string) => {
    if (!doc?.id || !selectionBar) return;
    if (hasUploading(noteFiles)) {
      message.warning('图片仍在上传中，请等待完成或先移除');
      return;
    }
    const { data } = await createAnnotationRequest(doc.id, {
      section_id: selectionBar.sectionId,
      section_title: selectionBar.sectionTitle,
      quote: selectionBar.quote,
      prefix: selectionBar.prefix,
      suffix: selectionBar.suffix,
      start_offset: selectionBar.start,
      end_offset: selectionBar.end,
      color,
      note,
      attachments: stagedIds(noteFiles),
    });
    setAnnotations((prev) => [...prev, data]);
    stagedIds(noteFiles).forEach((id) => claimedIdsRef.current.add(id));
    noteFiles.clear();
    clearSelection();
    setPanelOpen(true);
    setPanelTab('notes');
    void openAnnotation(data);
    if (!note) message.success('已划重点');
  };

  const updateAnnotation = async (patch: Partial<RequirementAnnotation>) => {
    if (!activeAnnotation) return;
    await updateAnnotationRequest(activeAnnotation.id, patch);
    setAnnotations((prev) => prev.map((item) => (item.id === activeAnnotation.id ? { ...item, ...patch } : item)));
    setActiveAnnotation((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const deleteAnnotation = (annotation: RequirementAnnotation) => {
    openDangerConfirm(modal, {
      title: '删除这条批注及其留言？',
      content: annotation.quote,
      onConfirm: async () => {
        await deleteAnnotationRequest(annotation.id);
        setAnnotations((prev) => prev.filter((item) => item.id !== annotation.id));
        setActiveAnnotation((prev) => (prev?.id === annotation.id ? null : prev));
        message.success('已删除');
      },
    });
  };

  const sendNoteReply = async () => {
    if (!activeAnnotation) return;
    const attachments = stagedIds(replyFiles);
    if (!replyText.trim() && !attachments.length) return;
    if (hasUploading(replyFiles)) {
      message.warning('图片仍在上传中，请等待完成或先移除');
      return;
    }
    setReplySending(true);
    try {
      const { data } = await createAnnotationComment(activeAnnotation.id, {
        content: replyText.trim(),
        attachments,
        reply_to_id: replyTo?.id ?? null,
      });
      setNoteComments((prev) => [...prev, data]);
      setAnnotations((prev) => prev.map((item) => (item.id === activeAnnotation.id ? { ...item, comment_count: (item.comment_count || 0) + 1 } : item)));
      setReplyText('');
      setReplyTo(null);
      attachments.forEach((id) => claimedIdsRef.current.add(id));
      replyFiles.clear();
    } finally {
      setReplySending(false);
    }
  };


  return {
    annotations, setAnnotations, activeAnnotation, setActiveAnnotation, noteComments, setNoteComments,
    replyText, setReplyText, replySending, replyTo, setReplyTo, members,
    mentionQuery, setMentionQuery, mentionIndex, setMentionIndex, replyRef, noteDraft, setNoteDraft,
    noteColor, setNoteColor, composing, setComposing, selectionBar, setSelectionBar,
    noteFiles, replyFiles, dragTarget, setDragTarget, selbarRef, selbarHeight, setSelbarHeight,
    panelTab, setPanelTab, claimedIdsRef, loadAnnotations, captureSelection, clearSelection, stagedIds, hasUploading,
    discardStaged, stageImageFiles, dropHandlers, syncMentionQuery, mentionCandidates, pickMention,
    replyMentionKeys, openAnnotation, createAnnotation, updateAnnotation, deleteAnnotation, sendNoteReply,
  };
}
