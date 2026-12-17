/** 需求阅读器：滚动定位、进度、检索跳转与正文覆盖层。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RequirementAnnotation, RequirementDocument, RequirementPoint } from '../../../entities/requirement';
import { animateScrollTo } from '../../../shared/lib/scroll';
import { unwrapMarks, wrapAnnotation } from '../lib/readerText';
import type { ReaderSectionModel } from './useReaderDocument';

const READER_POS_KEY = 'tcm_req_reader_pos_';
const DRAWER_SETTLE_DELAY = 320;

export function useReaderScroll(input: {
  open: boolean;
  doc: RequirementDocument | null;
  model: ReaderSectionModel[];
  indexById: Map<string, number>;
  stateById: Map<string, ReaderSectionModel>;
  points: RequirementPoint[];
  focusPointId?: number | null;
  focusSectionId?: string | null;
  message: { warning: (_text: string) => void };
  fontSize: string;
  tocOpen: boolean;
  tocRef: { current: HTMLElement | null };
  contentRef: any;
  annotationsBySection: Map<string, RequirementAnnotation[]>;
  debouncedQuery: string;
  matchCounts: Map<string, number>;
  scrollRef: any;
  searchRef: any;
  progressBarRef: any;
}) {
  const {
    open, doc, model, indexById, stateById, points, focusPointId, focusSectionId, message,
    fontSize, tocOpen, tocRef, contentRef, annotationsBySection, debouncedQuery, matchCounts,
    scrollRef, searchRef, progressBarRef,
  } = input;
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hitIndex, setHitIndex] = useState(0);
  const resolveScroller = (): HTMLElement | null => scrollRef.current ?? document.querySelector<HTMLElement>('.req-reader-scroll');

  // 滚动同步用的可变引用，避免每帧触发额外渲染
  const indexRef = useRef(0);
  const activeIndexRef = useRef(-1);
  /** 章节偏移表：一次性批量测量，滚动时只做二分查找，避免每帧强制布局 */
  const offsetsRef = useRef<{ tops: number[]; maxScroll: number }>({ tops: [], maxScroll: 0 });
  const modelRef = useRef<ReaderSectionModel[]>([]);


  const measureOffsets = useCallback(() => {
    const root = resolveScroller();
    const list = modelRef.current;
    if (!root || !list.length) return;
    const rootTop = root.getBoundingClientRect().top;
    const scrollTop = root.scrollTop;
    const tops: number[] = [];
    for (let index = 0; index < list.length; index++) {
      const element = document.getElementById(`req-sec-${list[index].id}`);
      tops.push(element
        ? element.getBoundingClientRect().top - rootTop + scrollTop
        : (index ? tops[index - 1] + 200 : 0));
    }
    offsetsRef.current = { tops, maxScroll: Math.max(0, root.scrollHeight - root.clientHeight) };
  }, []);

  useEffect(() => {
    modelRef.current = model;
    offsetsRef.current = { tops: [], maxScroll: 0 };
  }, [model]);

  /** 字号/宽度变化会改变章节高度，需要重新测量偏移表（防抖，测量本身要读 180 次几何） */
  useEffect(() => {
    if (!open) return;
    const root = resolveScroller();
    if (!root) return;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => measureOffsets(), 200);
    });
    observer.observe(root);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [open, model, fontSize, measureOffsets]);


  /**
   * 滚动同步（原生监听 + rAF，不依赖 React 的 onScroll——原生 scroll 不冒泡收不到）：
   * 从上次位置做方向性游走定位当前章节，只在跨越章节时才触发一次渲染。
   */
  useEffect(() => {
    if (!open || !model.length) return;
    let cancelled = false;
    let frame = 0;
    let cleanup: (() => void) | null = null;

    const setup = () => {
      if (cancelled) return;
      const root = resolveScroller();
      if (!root) {
        // Drawer 内容尚未挂载：下一帧再试
        window.requestAnimationFrame(setup);
        return;
      }
      scrollRef.current = root;

      const sync = () => {
        frame = 0;
        const scrollTop = root.scrollTop;
        const { tops, maxScroll } = offsetsRef.current;
        const nextProgress = maxScroll > 0 ? Math.min(100, Math.round((scrollTop / maxScroll) * 100)) : 0;
        if (progressBarRef.current) progressBarRef.current.style.width = `${nextProgress}%`;
        if (!tops.length) return;
        // 二分查找当前章节：全程零布局读取
        const target = scrollTop + 24;
        let low = 0;
        let high = tops.length - 1;
        let index = 0;
        while (low <= high) {
          const mid = (low + high) >> 1;
          if (tops[mid] <= target) { index = mid; low = mid + 1; } else high = mid - 1;
        }
        indexRef.current = index;
        if (index !== activeIndexRef.current) {
          activeIndexRef.current = index;
          setActiveId(model[index].id);
        }
      };

      // 滚动停止后重新测量一次：content-visibility 会随着章节真正渲染而修正高度
      let refreshTimer = 0;
      const scheduleRefresh = () => {
        window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => { measureOffsets(); sync(); }, 260);
      };
      const onNativeScroll = () => {
        if (!frame) frame = window.requestAnimationFrame(sync);
        scheduleRefresh();
      };
      root.addEventListener('scroll', onNativeScroll, { passive: true });
      // 首屏等 Drawer 动画结束后测量一次再同步
      window.setTimeout(() => { measureOffsets(); sync(); }, 360);
      cleanup = () => {
        root.removeEventListener('scroll', onNativeScroll);
        window.clearTimeout(refreshTimer);
        if (frame) window.cancelAnimationFrame(frame);
      };
    };

    setup();
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [open, model, measureOffsets]);

  const jumpTo = useCallback((sectionId: string) => {
    const scroller = resolveScroller();
    const at = indexById.get(sectionId);
    if (!scroller || at === undefined) return;
    if (!offsetsRef.current.tops.length) measureOffsets();
    const top = offsetsRef.current.tops[at] ?? 0;
    animateScrollTo(scroller, Math.max(0, top - 8));
    setActiveId(sectionId);
    indexRef.current = at;
    activeIndexRef.current = at;
  }, [indexById, measureOffsets]);

  /* 打开时定位：章节链接 > 需求点匹配 > 上次阅读位置。
     同一次打开只应用一次，避免需求点/批注数据到达后重复跳走用户已经滚动到的位置。 */
  const focusAppliedRef = useRef('');
  useEffect(() => {
    if (!open) {
      focusAppliedRef.current = '';
      return;
    }
    if (!doc?.id) return;
    if (!model.length) {
      // 有原文却没有 Markdown 标题：章节树为空，任何需求点都定位不了，明确告知而不是点了没反应。
      // 键带 no-sections 前缀与下面「doc.id|章节|需求点」的键区分：原文可随时补上标题（阅读器不关闭），
      // 两处共用同一个键会让补标题后本该执行的定位被此处已消费的键静默跳过（doc.id 是数字，前缀不会相撞）。
      const emptyKey = `no-sections|${doc.id}|${focusPointId || ''}`;
      if (doc.raw_content && focusPointId && focusAppliedRef.current !== emptyKey) {
        focusAppliedRef.current = emptyKey;
        message.warning('原文没有章节标题（## / ###），无法定位到具体需求点；请先给原文补上标题');
      }
      return;
    }
    const focusPoint = focusPointId ? points.find((item) => item.id === focusPointId) : null;
    // 需求点数据未就绪时不消费本次定位机会，等数据到达后再定位
    if (focusPointId && !focusPoint && !points.length) return;
    const focusKey = `${doc.id}|${focusSectionId || ''}|${focusPointId || ''}`;
    if (focusAppliedRef.current === focusKey) return;
    focusAppliedRef.current = focusKey;
    let target: string | null = null;
    if (focusSectionId && stateById.has(focusSectionId)) {
      target = focusSectionId;
    } else if (focusPoint) {
      const hit = model.find((section) => section.matched.some((point) => point.id === focusPoint.id));
      if (hit) {
        target = hit.id;
      } else {
        // 未匹配到章节时给明确反馈并回到顶部：静默落回上次阅读位置会让人以为「定位到了别处」
        message.warning(`需求点「${focusPoint.title}」在原文中没有对应章节，已回到文档顶部`);
        window.setTimeout(() => {
          const scroller = resolveScroller();
          if (scroller) animateScrollTo(scroller, 0);
        }, DRAWER_SETTLE_DELAY);
        return;
      }
    }
    if (!target) {
      const saved = localStorage.getItem(`${READER_POS_KEY}${doc.id}`);
      if (saved && stateById.has(saved)) target = saved;
    }
    if (target) {
      setActiveId(target);
      window.setTimeout(() => jumpTo(target as string), DRAWER_SETTLE_DELAY);
    }
    // 仅在打开或定位目标变化时执行一次
  }, [open, doc?.id, focusPointId, focusSectionId, model, stateById, jumpTo, points, message]);

  useEffect(() => {
    if (!open || !doc?.id || !activeId) return;
    localStorage.setItem(`${READER_POS_KEY}${doc.id}`, activeId);
  }, [open, doc?.id, activeId]);

  /* 让当前章节在目录里保持可见：直接算 scrollTop，避免 scrollIntoView 级联滚动祖先 */
  useEffect(() => {
    if (!tocOpen || !activeId) return;
    const list = tocRef.current?.querySelector<HTMLElement>('.req-reader-toc-list');
    const item = list?.querySelector<HTMLElement>('.req-reader-toc-item.is-active');
    if (!list || !item) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - 8;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 8;
  }, [activeId, tocOpen]);

  /* 正文覆盖层：先重画批注高亮，再画检索命中（检索跳过已加批注的文本）；防抖 */
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const root = contentRef.current;
      if (!root) return;
      unwrapMarks(root, 'mark.req-reader-note');
      unwrapMarks(root, 'mark.req-reader-mark');

      for (const [sectionId, list] of annotationsBySection) {
        const section = document.getElementById(`req-sec-${sectionId}`);
        if (!section) continue;
        const sectionText = section.textContent || '';
        // 偏移降序处理：前序切分会改变后续文本节点，从后往前包裹保持偏移有效
        [...list]
          .sort((a, b) => b.start_offset - a.start_offset)
          .forEach((annotation) => wrapAnnotation(section, annotation, sectionText));
      }

      const needle = debouncedQuery.trim().toLowerCase();
      if (!needle) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const targets: Text[] = [];
      let node = walker.nextNode();
      while (node) {
        const text = node as Text;
        if (text.nodeValue && text.nodeValue.toLowerCase().includes(needle) && !(text.parentElement?.closest('mark'))) {
          targets.push(text);
        }
        node = walker.nextNode();
      }
      for (const text of targets) {
        const raw = text.nodeValue || '';
        const lower = raw.toLowerCase();
        const fragment = document.createDocumentFragment();
        let cursor = 0;
        let index = lower.indexOf(needle);
        while (index !== -1) {
          if (index > cursor) fragment.appendChild(document.createTextNode(raw.slice(cursor, index)));
          const mark = document.createElement('mark');
          mark.className = 'req-reader-mark';
          mark.textContent = raw.slice(index, index + needle.length);
          fragment.appendChild(mark);
          cursor = index + needle.length;
          index = lower.indexOf(needle, cursor);
        }
        if (cursor < raw.length) fragment.appendChild(document.createTextNode(raw.slice(cursor)));
        text.parentNode?.replaceChild(fragment, text);
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [debouncedQuery, model, open, annotationsBySection]);

  /* 命中跳转 */
  const allHits = useMemo(() => {
    const list: Array<{ sectionId: string }> = [];
    for (const section of model) {
      const hits = matchCounts.get(section.id) || 0;
      for (let i = 0; i < hits; i++) list.push({ sectionId: section.id });
    }
    return list;
  }, [model, matchCounts]);

  const gotoHit = useCallback((step: number) => {
    if (!allHits.length) return;
    const next = (hitIndex + step + allHits.length) % allHits.length;
    setHitIndex(next);
    jumpTo(allHits[next].sectionId);
  }, [allHits, hitIndex, jumpTo]);

  /* 快捷键：/ 聚焦检索、n/p 上下跳转（输入态除外；Esc 由 Drawer 处理） */
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (typing) return;
      if (event.key === '/') { event.preventDefault(); searchRef.current?.focus?.(); return; }
      if (event.key === 'n') gotoHit(1);
      if (event.key === 'p') gotoHit(-1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, gotoHit]);

  return { activeId, setActiveId, hitIndex, setHitIndex, jumpTo, gotoHit, allHits, measureOffsets, resolveScroller };
}
