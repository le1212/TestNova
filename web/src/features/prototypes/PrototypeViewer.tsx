/**
 * 原型画板查看器：左侧画板列表（缩略图 + 名称检索），右侧缩放画布（滚轮缩放、拖拽平移）。
 * requirement 传入时进入绑定模式：可把当前画板绑定到该需求文档的章节（章节 id + 标题随绑定落库快照），
 * 并展示既有绑定与漂移修复入口。绑定以人工操作为准，不做自动匹配——画板名与章节标题词面差异大，
 * 自动匹配必然产生错绑，这与「先验证后设计」的测试纪律同源。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as AntApp, Button, Empty, Input, Select, Space, Spin, Tag, Tooltip } from 'antd';
import { ExpandOutlined, FileTextOutlined, LinkOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons';
import {
  createPrototypeBoardLink,
  deletePrototypeLink,
  getPrototypeBoards,
  listPrototypeLinks,
  listPrototypes,
  updatePrototypeLink,
} from '../../entities/prototype';
import type { ReaderSection } from '../../entities/requirement';
import ProtoConsistencyPanel from './ProtoConsistencyPanel';
import ProtoDocDraftModal from './ProtoDocDraftModal';
import PrototypeSidebar from './ui/PrototypeSidebar';
import PrototypeCanvas from './ui/PrototypeCanvas';
import { boardImageUrl } from './lib/boardImage';
import type { PrototypeBoard, PrototypeRow, PrototypeViewerProps } from './types';

export type { PrototypeRow } from './types';

interface LinkRow {
  id: number;
  requirement_id: number;
  prototype_id: number;
  board_id: number | null;
  board_name: string;
  section_id: string;
  section_title: string;
  drifted: number;
  prototype_name: string;
  image_url?: string | null;
  thumb_url?: string | null;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;

export default function PrototypeViewer({ projectId, requirement, onChanged, height, initialPrototypeId }: PrototypeViewerProps) {
  const { modal } = AntApp.useApp();
  const [prototypes, setPrototypes] = useState<PrototypeRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [boards, setBoards] = useState<PrototypeBoard[]>([]);
  const [boardsLoading, setBoardsLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [selectedBoardId, setSelectedBoardId] = useState<number | null>(null);
  const [bindings, setBindings] = useState<LinkRow[]>([]);
  const [bindSectionId, setBindSectionId] = useState<string | undefined>(undefined);
  const [repairId, setRepairId] = useState<number | null>(null);
  const [repairSectionId, setRepairSectionId] = useState<string | undefined>(undefined);
  const [draftOpen, setDraftOpen] = useState(false);

  // 缩放画布状态：scale/tx/ty 全部走 ref 同步 + 单一 state 触发渲染，拖拽频繁 setState 会卡
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [transform, setTransform] = useState({ scale: 1, x: 0, y: 0 });
  const transformRef = useRef(transform);
  transformRef.current = transform;
  /** 画板原图尺寸：驱动「布局级缩放」——img 直接设 CSS 宽高走浏览器高质量重采样，
   *  不用 transform: scale（合成器按原始尺寸栅格化再缩小，适应态文字必然发虚） */
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const naturalRef = useRef<{ w: number; h: number } | null>(null);
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  const setNaturalSize = useCallback((size: { w: number; h: number } | null) => {
    naturalRef.current = size;
    setNatural(size);
  }, []);

  const sections = requirement?.sections;
  const sectionsById = useMemo(() => new Map((sections || []).map((s) => [s.id, s])), [sections]);

  const loadPrototypes = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const { data } = await listPrototypes<PrototypeRow[]>(projectId);
      setPrototypes(data);
      setActiveId((prev) => {
        // 卡片入口显式指定了原型：优先定位它；否则保留已有选择，最后回落列表第一条
        if (initialPrototypeId && data.some((item) => item.id === initialPrototypeId)) return initialPrototypeId;
        if (prev && data.some((item) => item.id === prev)) return prev;
        return data[0]?.id ?? null;
      });
    } finally {
      setLoading(false);
    }
  }, [projectId, initialPrototypeId]);

  useEffect(() => {
    loadPrototypes();
  }, [loadPrototypes]);

  const loadBoards = useCallback(async (prototypeId: number | null) => {
    if (!prototypeId) {
      setBoards([]);
      return;
    }
    setBoardsLoading(true);
    try {
      const { data } = await getPrototypeBoards<{ boards: PrototypeBoard[] }>(prototypeId);
      setBoards(data.boards || []);
    } finally {
      setBoardsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBoards(activeId);
    // 画板选择跟随原型切换：默认回到第一个画板，避免停留在已不存在的 id 上
    setSelectedBoardId(null);
    setTransform({ scale: 1, x: 0, y: 0 });
    setNaturalSize(null);
  }, [activeId, loadBoards, setNaturalSize]);

  const loadBindings = useCallback(async () => {
    if (!requirement?.id) {
      setBindings([]);
      return;
    }
    const { data } = await listPrototypeLinks<LinkRow[]>(requirement.id);
    setBindings(data);
  }, [requirement?.id]);

  useEffect(() => {
    loadBindings();
  }, [loadBindings]);

  const activePrototype = prototypes.find((item) => item.id === activeId) || null;
  const filteredBoards = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return boards;
    return boards.filter((board) => board.name.toLowerCase().includes(kw));
  }, [boards, keyword]);
  const selectedBoard = boards.find((board) => board.id === selectedBoardId) || filteredBoards[0] || null;

  /** 切换画板即清空旧图尺寸：新图 onLoad 前不沿用旧尺寸，避免瞬时拉伸错形 */
  const selectedBoardKey = selectedBoard ? `${activeId}:${selectedBoard.id}` : '';
  useEffect(() => {
    setNaturalSize(null);
  }, [selectedBoardKey, setNaturalSize]);

  const boundBoardIds = useMemo(() => new Set(bindings.filter((item) => item.board_id).map((item) => item.board_id as number)), [bindings]);

  /** 绑定列表只显示当前原型的绑定：loadBindings 按文档拉全量，切换原型后不过滤会残留上一个原型的绑定 */
  const activeBindings = useMemo(
    () => bindings.filter((item) => item.prototype_id === activeId),
    [bindings, activeId]
  );

  /** 客户端漂移判定：章节 id 找不到或标题快照与当前解析结果不一致即视为漂移。 */
  const isDrifted = useCallback((link: LinkRow): boolean => {
    if (link.drifted) return true;
    if (!sections || !link.section_id) return false;
    const section = sectionsById.get(link.section_id);
    return !section || section.title !== link.section_title;
  }, [sections, sectionsById]);

  const applyTransform = useCallback((next: { scale: number; x: number; y: number }) => {
    const clamped = { ...next, scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, next.scale)) };
    setTransform(clamped);
  }, []);

  const fitBoard = useCallback(() => {
    const wrap = canvasRef.current;
    const natural = naturalRef.current;
    if (!wrap || !natural) {
      setTransform({ scale: 1, x: 0, y: 0 });
      return;
    }
    const scale = Math.min(wrap.clientWidth / natural.w, wrap.clientHeight / natural.h, 1);
    applyTransform({
      scale,
      x: Math.max(0, (wrap.clientWidth - natural.w * scale) / 2),
      y: Math.max(0, (wrap.clientHeight - natural.h * scale) / 2),
    });
  }, [applyTransform]);

  /** 以画布中心为锚点缩放（工具栏 +/− 按钮），滚轮缩放另有以光标为锚点的实现 */
  const zoomBy = useCallback((factor: number) => {
    const wrap = canvasRef.current;
    const current = transformRef.current;
    const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * factor));
    if (!wrap) {
      applyTransform({ ...current, scale: nextScale });
      return;
    }
    const px = wrap.clientWidth / 2;
    const py = wrap.clientHeight / 2;
    const ratio = nextScale / current.scale;
    applyTransform({
      scale: nextScale,
      x: px - (px - current.x) * ratio,
      y: py - (py - current.y) * ratio,
    });
  }, [applyTransform]);

  useEffect(() => {
    const wrap = canvasRef.current;
    if (!wrap) return;
    const onWheel = (event: WheelEvent) => {
      if (!selectedBoard) return;
      event.preventDefault();
      const current = transformRef.current;
      const rect = wrap.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * Math.exp(-event.deltaY * 0.0015)));
      const ratio = nextScale / current.scale;
      applyTransform({
        scale: nextScale,
        x: px - (px - current.x) * ratio,
        y: py - (py - current.y) * ratio,
      });
    };
    wrap.addEventListener('wheel', onWheel, { passive: false });
    return () => wrap.removeEventListener('wheel', onWheel);
  }, [selectedBoard, applyTransform]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!selectedBoard || event.button !== 0) return;
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.classList.add('is-dragging');
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const current = transformRef.current;
    applyTransform({
      scale: current.scale,
      x: current.x + (event.clientX - drag.x),
      y: current.y + (event.clientY - drag.y),
    });
    drag.x = event.clientX;
    drag.y = event.clientY;
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    event.currentTarget.classList.remove('is-dragging');
  };

  const openLinkPrototype = (row: PrototypeRow) => {
    modal.confirm({
      title: '离开系统打开外部链接？',
      content: `将在新标签页打开：${row.link_url}`,
      okText: '打开',
      onOk: () => window.open(row.link_url, '_blank', 'noopener'),
    });
  };

  const bindBoard = async () => {
    if (!requirement?.id || !selectedBoard || !activeId) return;
    const section = bindSectionId ? sectionsById.get(bindSectionId) : null;
    await createPrototypeBoardLink({
      board_id: selectedBoard.id,
      requirement_id: requirement.id,
      section_id: section?.id || '',
      section_title: section?.title || '',
    });
    setBindSectionId(undefined);
    await loadBindings();
    onChanged?.();
  };

  const unbind = async (linkId: number) => {
    await deletePrototypeLink(linkId);
    await loadBindings();
    onChanged?.();
  };

  const saveRepair = async (link: LinkRow) => {
    const section = repairSectionId ? sectionsById.get(repairSectionId) : null;
    await updatePrototypeLink(link.id, {
      section_id: section?.id ?? link.section_id,
      section_title: section?.title ?? link.section_title,
      clear_drift: true,
    });
    setRepairId(null);
    setRepairSectionId(undefined);
    await loadBindings();
    onChanged?.();
  };

  const sectionOptions = useMemo(
    () => (sections || []).map((s) => ({ value: s.id, label: `${'　'.repeat(s.depth)}${s.title}` })),
    [sections]
  );

  const boardCountLabel = (row: PrototypeRow) => (row.source_type === 'link' ? '外链' : `${row.board_count} 画板`);

  return (
    <div className="proto-viewer" style={height ? { height } : undefined}>
      <PrototypeSidebar
        loading={loading}
        prototypes={prototypes}
        activeId={activeId}
        onSelectPrototype={setActiveId}
        onReloadPrototypes={() => void loadPrototypes()}
        activePrototype={activePrototype}
        onDraftOpen={() => setDraftOpen(true)}
        onOpenLink={openLinkPrototype}
        keyword={keyword}
        onKeywordChange={setKeyword}
        boardsLoading={boardsLoading}
        filteredBoards={filteredBoards}
        boards={boards}
        selectedBoard={selectedBoard}
        onSelectBoard={(board) => { setSelectedBoardId(board.id); setTransform({ scale: 1, x: 0, y: 0 }); }}
        requirement={requirement}
        boundBoardIds={boundBoardIds}
        bindSectionId={bindSectionId}
        onBindSectionChange={setBindSectionId}
        sectionOptions={sectionOptions}
        onBind={() => void bindBoard()}
        activeBindings={activeBindings}
        isDrifted={isDrifted}
        repairId={repairId}
        repairSectionId={repairSectionId}
        onRepairStart={(link) => { setRepairId(link.id); setRepairSectionId(link.section_id || undefined); }}
        onRepairSectionChange={setRepairSectionId}
        onRepairSave={(link) => void saveRepair(link)}
        onRepairCancel={() => setRepairId(null)}
        onUnbind={(id) => void unbind(id)}
        sections={sections}
        boardCountLabel={boardCountLabel}
      />

      <PrototypeCanvas
        selectedBoard={selectedBoard}
        activePrototype={activePrototype}
        activeId={activeId}
        scale={transform.scale}
        offset={{ x: transform.x, y: transform.y }}
        natural={natural}
        canvasRef={canvasRef}
        onZoom={(factor) => zoomBy(factor)}
        onFit={fitBoard}
        onReset={() => applyTransform({ scale: 1, x: 0, y: 0 })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onImageLoad={(event) => {
          const img = event.currentTarget;
          setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
          fitBoard();
        }}
      />
      <ProtoDocDraftModal
        open={draftOpen}
        projectId={projectId}
        initialPrototypeId={activePrototype?.id ?? null}
        onClose={() => setDraftOpen(false)}
      />
    </div>
  );
}

/** 画板缩略图：加载失败静默回退为占位块，不在列表里弹错误。 */
