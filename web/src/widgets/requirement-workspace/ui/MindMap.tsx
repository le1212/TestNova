/** Requirement mind-map renderer with zoom, pan, export, and saved AI detail. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  List,
  Modal,
  Space,
  Spin,
  Tag,
  Tooltip,
  message,
  Empty,
} from 'antd';
import { ArrowsAltOutlined, DownloadOutlined, MinusOutlined, PlusOutlined, ShrinkOutlined } from '@ant-design/icons';
import { triggerDownload } from '../../../shared/api/client';
import { analyzeMindMapPoint, readRequirementMindMap } from '../api/mindMap';
import { errorText } from '../../../shared/lib/errorText';
import { GrokBall, GROK_EMOTION } from '../../../shared/ui';
import { AiSections } from '../../../entities/requirement';

interface AiAnalysis {
  markdown?: string;
  understanding?: string[];
  acceptance_criteria?: string[];
  risks?: string[];
  test_scenarios?: string[];
  coverage_suggestions?: string[];
  sources?: { source_id: string; title: string; excerpt: string }[];
  code?: string;
  type?: string;
  category?: string;
  updated_at?: string;
  status?: 'pending' | 'running' | 'completed' | 'failed' | 'stale';
}

interface MindMapItem {
  id: number;
  title: string;
  description: string;
  priority: string;
  status: string;
  /** 关联用例数：>0 即视为已覆盖（节点右侧显示绿色标记） */
  case_count?: number;
  /** 该需求点参与的业务场景数（节点左下角场景角标） */
  scenario_count?: number;
  aiAnalysis?: AiAnalysis | null;
}

interface MindMapData {
  id: number;
  name: string;
  version: string;
  description: string;
  groups: { name: string; items: MindMapItem[] }[];
}

type ItemLayout = MindMapItem & { x: number; y: number; w: number; h: number };
type GroupLayout = { name: string; x: number; y: number; w: number; h: number; centerY: number; items: ItemLayout[] };

const COLORS: Record<string, string> = { P0: '#c0392b', P1: '#d98e32', P2: '#2f4a7d', P3: '#8a8f98' };
const ROOT = { x: 28, w: 190, h: 84 };
const GROUP = { x: 300, w: 210, h: 78 };
const POINT = { x: 590, minW: 520, h: 104 };
/** 卡片标题右侧要留出覆盖/优先级/AI 按钮的位置，正文行只留右边距。 */
const POINT_TEXT = { titleRight: 156, bodyRight: 30, titleFont: 12.5, bodyFont: 10.5 };
const ITEM_GAP = 14;
const GROUP_GAP = 28;

function normalizeText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  if (Array.isArray(value)) return value.map(normalizeText).filter(Boolean).join(' ').trim();
  if (typeof value === 'object') {
    const item = value as Record<string, unknown>;
    return normalizeText(item.text || item.content || item.description || item.title || item.name || item.value);
  }
  return '';
}

/** 全角字符（中日韩、全角标点）按字号宽估算，半角约 0.55 字号宽。 */
const WIDE_CHAR = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

function charWidth(char: string, fontSize: number): number {
  return WIDE_CHAR.test(char) ? fontSize : fontSize * 0.55;
}

/** 收尾省略号：保留能塞进 maxWidth 的字符数（含省略号自身宽度）。 */
function ellipsize(line: string, maxWidth: number, fontSize: number): string {
  const dots = charWidth('…', fontSize);
  let width = 0;
  let kept = '';
  for (const char of line) {
    const charSize = charWidth(char, fontSize);
    if (width + charSize + dots > maxWidth) break;
    kept += char;
    width += charSize;
  }
  return kept ? `${kept}…` : '…';
}

function wrapText(value: unknown, maxWidth: number, fontSize: number): string[] {
  const raw = normalizeText(value);
  if (!raw) return [];
  // 逐行清理 Markdown 前缀后再汇成一段：折行由宽度决定，不再受原换行位置限制
  const text = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*#{1,6}\s*/, '').replace(/^\s*[-*+]\s+/, '• ').trim())
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!text) return [];
  const lines: string[] = [];
  let current = '';
  let width = 0;
  for (const char of text) {
    const charSize = charWidth(char, fontSize);
    if (width + charSize > maxWidth && current) {
      lines.push(current);
      current = '';
      width = 0;
    }
    current += char;
    width += charSize;
  }
  if (current) lines.push(current);
  return lines;
}

/** 按像素宽度折行；超出 maxLines 时末行以省略号收尾，保证文字不越出节点边界。 */
function wrapLines(value: unknown, maxWidth: number, fontSize: number, maxLines = 2): string[] {
  const lines = wrapText(value, maxWidth, fontSize);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = ellipsize(kept[maxLines - 1], maxWidth, fontSize);
  return kept;
}

function detailSections(analysis: AiAnalysis) {
  return [
    { title: '需求理解', values: analysis.understanding || [] },
    { title: '风险与歧义', values: analysis.risks || [] },
    { title: '验收标准', values: analysis.acceptance_criteria || [] },
    { title: '建议测试场景', values: analysis.test_scenarios || [] },
    { title: '已有用例覆盖建议', values: analysis.coverage_suggestions || [] },
  ].filter((section) => section.values.length);
}

function MindMap({ requirementId, open }: { requirementId: number; open: boolean }) {
  const [data, setData] = useState<MindMapData | null>(null);
  const [loading, setLoading] = useState(false);
  const [pointAiLoading, setPointAiLoading] = useState<number | null>(null);
  const [analysisPoint, setAnalysisPoint] = useState<MindMapItem | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [zoom, setZoom] = useState(1);
  const [viewportWidth, setViewportWidth] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setAnalysisPoint(null);
    setCollapsed(new Set());
    setZoom(1);
    readRequirementMindMap(requirementId)
      .then(({ data: value }) => setData(value))
      .catch(() => message.error('思维导图加载失败'))
      .finally(() => setLoading(false));
  }, [requirementId, open]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const update = () => setViewportWidth(viewport.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [open]);

  const layout = useMemo(() => {
    if (!data) return { groups: [] as GroupLayout[], width: 1160, height: 360, rootY: 146, pointWidth: POINT.minW };
    const pointWidth = Math.max(POINT.minW, viewportWidth - POINT.x - 44);
    const groups: GroupLayout[] = [];
    let cursor = 48;
    for (const group of data.groups) {
      const isCollapsed = collapsed.has(group.name);
      const items: ItemLayout[] = [];
      let itemCursor = cursor;
      if (!isCollapsed) {
        for (const item of group.items) {
          items.push({ ...item, x: POINT.x, y: itemCursor, w: pointWidth, h: POINT.h });
          itemCursor += POINT.h + ITEM_GAP;
        }
      }
      const groupHeight = isCollapsed ? GROUP.h : Math.max(GROUP.h, itemCursor - cursor - ITEM_GAP);
      groups.push({ name: group.name, x: GROUP.x, y: cursor + groupHeight / 2 - GROUP.h / 2, w: GROUP.w, h: GROUP.h, centerY: cursor + groupHeight / 2, items });
      cursor += groupHeight + GROUP_GAP;
    }
    const height = Math.max(260, cursor - GROUP_GAP + 48);
    return { groups, width: Math.max(POINT.x + pointWidth + 48, viewportWidth - 32), height, rootY: height / 2 - ROOT.h / 2, pointWidth };
  }, [data, collapsed, viewportWidth]);

  const analyzePoint = async (point: ItemLayout) => {
    if (point.aiAnalysis?.status === 'completed') {
      setAnalysisPoint(point);
      return;
    }
    setPointAiLoading(point.id);
    try {
      // stale = 需求点内容已变，须 force 绕过缓存强制重生成，否则永远拿到旧结果。
      const { data: result } = await analyzeMindMapPoint(requirementId, point.id, point.aiAnalysis?.status === 'stale');
      setData((previous) => previous ? ({
        ...previous,
        groups: previous.groups.map((group) => ({
          ...group,
          items: group.items.map((item) => item.id === point.id ? { ...item, aiAnalysis: result.analysis } : item),
        })),
      }) : previous);
      setAnalysisPoint({ ...point, aiAnalysis: result.analysis });
    } catch (error: any) {
      message.error(errorText(error, 'AI 分析失败'));
    } finally {
      setPointAiLoading(null);
    }
  };

  const toggleGroup = (name: string) => setCollapsed((previous) => {
    const next = new Set(previous);
    if (next.has(name)) next.delete(name); else next.add(name);
    return next;
  });

  const fitView = () => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    setZoom(Math.max(0.55, Math.min(1.15, (viewport.clientWidth - 32) / layout.width)));
  };

  const exportPng = async () => {
    if (!svgRef.current || !data) return;
    const xml = new XMLSerializer().serializeToString(svgRef.current);
    const image = new Image();
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = reject; image.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(xml)))}`; });
    const canvas = document.createElement('canvas');
    canvas.width = layout.width * 2; canvas.height = layout.height * 2;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.fillStyle = '#f7f9fc'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (blob) triggerDownload(blob, `思维导图_${data.name || '需求'}.png`);
  };

  if (loading) return <div style={{ textAlign: 'center', padding: 60 }}><Spin /></div>;
  if (!data) return <Empty description="暂无需求数据" style={{ padding: 60 }} />;

  const totalPoints = data.groups.reduce((count, group) => count + group.items.length, 0);
  const allCollapsed = data.groups.length > 0 && data.groups.every((group) => collapsed.has(group.name));
  const selectedAnalysis = analysisPoint?.aiAnalysis;
  const sections = selectedAnalysis ? detailSections(selectedAnalysis) : [];

  return <div className="mindmap-shell">
    <div className="mindmap-toolbar">
      <div className="mindmap-summary"><span className="mindmap-title">{data.name}</span>{data.version && <span className="mindmap-version">v{data.version}</span>}<span className="mindmap-count">{data.groups.length} 个模块 · {totalPoints} 个需求点</span></div>
      <Space size={4} wrap>
        <Tooltip title={allCollapsed ? '展开全部模块' : '收起全部模块'}><Button size="small" icon={<ShrinkOutlined />} onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(data.groups.map((group) => group.name)))} /></Tooltip>
        <Tooltip title="适应画布"><Button size="small" icon={<ArrowsAltOutlined />} onClick={fitView} /></Tooltip>
        <Tooltip title="缩小"><Button size="small" icon={<MinusOutlined />} onClick={() => setZoom((value) => Math.max(0.55, +(value - 0.1).toFixed(2)))} /></Tooltip>
        <span className="mindmap-zoom">{Math.round(zoom * 100)}%</span>
        <Tooltip title="放大"><Button size="small" icon={<PlusOutlined />} onClick={() => setZoom((value) => Math.min(1.5, +(value + 0.1).toFixed(2)))} /></Tooltip>
        <Button size="small" type="primary" icon={<DownloadOutlined />} onClick={exportPng}>导出 PNG</Button>
      </Space>
    </div>
    <div className="mindmap-viewport" ref={viewportRef}>
      <div className="mindmap-canvas" style={{ width: layout.width * zoom, height: layout.height * zoom }}>
        <svg ref={svgRef} width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} xmlns="http://www.w3.org/2000/svg" style={{ transform: `scale(${zoom})`, transformOrigin: 'top left', fontFamily: "'Microsoft YaHei', sans-serif" }}>
          <defs><filter id="mindmap-shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="2" stdDeviation="3" floodOpacity="0.12" /></filter></defs>
          <rect width={layout.width} height={layout.height} fill="#f7f9fc" />
          <g fill="none" stroke="#b8c5d8" strokeWidth="1.5">
            {layout.groups.map((group) => <path key={`root-${group.name}`} d={`M ${ROOT.x + ROOT.w} ${layout.rootY + ROOT.h / 2} C ${ROOT.x + ROOT.w + 45} ${layout.rootY + ROOT.h / 2}, ${GROUP.x - 55} ${group.centerY}, ${GROUP.x} ${group.centerY}`} />)}
            {layout.groups.flatMap((group) => group.items.map((item) => <path key={`item-${item.id}`} d={`M ${GROUP.x + GROUP.w} ${group.centerY} C ${GROUP.x + GROUP.w + 35} ${group.centerY}, ${POINT.x - 35} ${item.y + POINT.h / 2}, ${POINT.x} ${item.y + POINT.h / 2}`} stroke="#d2dbe8" />))}
          </g>
          <g filter="url(#mindmap-shadow)"><rect x={ROOT.x} y={layout.rootY} width={ROOT.w} height={ROOT.h} rx="12" fill="#2f4a7d" />{wrapLines(data.name, ROOT.w - 32, 14, 2).map((line, index) => <text key={`root-${index}`} x={ROOT.x + 16} y={layout.rootY + 25 + index * 17} fill="#fff" fontSize="14" fontWeight="700">{line}</text>)}<text x={ROOT.x + 16} y={layout.rootY + ROOT.h - 14} fill="rgba(255,255,255,.72)" fontSize="11">需求文档 · {totalPoints} 个需求点</text></g>
          {layout.groups.map((group) => <g key={group.name}>
            <g filter="url(#mindmap-shadow)" style={{ cursor: 'pointer' }} onClick={() => toggleGroup(group.name)}><rect x={group.x} y={group.y} width={group.w} height={group.h} rx="10" fill={collapsed.has(group.name) ? '#f0f3f8' : '#eaf1fb'} stroke="#6e8fbd" />{wrapLines(group.name, group.w - 46, 13, 2).map((line, index) => <text key={`group-${index}`} x={group.x + 16} y={group.y + 24 + index * 16} fill="#2f4a7d" fontSize="13" fontWeight="700">{index === 0 ? `${collapsed.has(group.name) ? '▶' : '▼'} ${line}` : line}</text>)}<text x={group.x + 16} y={group.y + group.h - 13} fill="#6e7d91" fontSize="11">{collapsed.has(group.name) ? '已收起' : `${group.items.length} 个需求点`}</text></g>
            {group.items.map((item) => <React.Fragment key={item.id}>
              <clipPath id={`point-clip-${item.id}`}><rect x={item.x} y={item.y} width={item.w} height={item.h} rx="9" /></clipPath>
              <g filter="url(#mindmap-shadow)" clipPath={`url(#point-clip-${item.id})`}><rect x={item.x} y={item.y} width={item.w} height={item.h} rx="9" fill="#fff" stroke="#d8e0eb" /><rect x={item.x} y={item.y} width="4" height={item.h} rx="2" fill={COLORS[item.priority] || COLORS.P2} />{wrapLines(item.title, item.w - 18 - POINT_TEXT.titleRight, POINT_TEXT.titleFont, 2).map((line, index) => <text key={`title-${index}`} x={item.x + 18} y={item.y + 24 + index * 16} fill="#24292f" fontSize={POINT_TEXT.titleFont} fontWeight="600">{line}</text>)}{wrapLines(item.description, item.w - 18 - POINT_TEXT.bodyRight, POINT_TEXT.bodyFont, 2).map((line, index) => <text key={`desc-${index}`} x={item.x + 18} y={item.y + 58 + index * 14} fill="#7b8797" fontSize={POINT_TEXT.bodyFont}>{line}</text>)}{!!item.scenario_count && <g><rect x={item.x + 18} y={item.y + 84} width={62} height={16} rx={8} fill="#eaf1fe" /><text x={item.x + 25} y={item.y + 96} fill="#2e6be6" fontSize="10" fontWeight="600">场景 {item.scenario_count}</text></g>}<text x={item.x + item.w - 92} y={item.y + 22} textAnchor="end" fontSize="10" fontWeight="600" fill={item.case_count ? '#12805c' : '#c44747'}>{item.case_count ? `✓ 已覆盖 ${item.case_count}` : '未覆盖'}</text><text x={item.x + item.w - 48} y={item.y + 22} textAnchor="end" fill={COLORS[item.priority] || COLORS.P2} fontSize="10" fontWeight="600">{item.priority || 'P2'}</text></g>
              <g transform={`translate(${item.x + item.w - 22}, ${item.y + 10})`} onClick={(event) => { event.stopPropagation(); void analyzePoint(item); }} style={{ cursor: 'pointer' }} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void analyzePoint(item); } }}><title>{item.aiAnalysis?.status === 'completed' ? '查看已保存的 AI 分析' : item.aiAnalysis?.status === 'stale' ? 'AI 分析已过期，点击重新生成' : '生成 AI 分析'}</title><foreignObject width={22} height={22}><GrokBall emotion={pointAiLoading === item.id ? GROK_EMOTION.thinking : GROK_EMOTION.curious} size={22} lite label={pointAiLoading === item.id ? 'AI 分析中' : '生成 AI 分析'} /></foreignObject></g>
            </React.Fragment>)}
          </g>)}
        </svg>
      </div>
    </div>
    <Modal title={analysisPoint ? `AI 分析详情 · ${analysisPoint.title}` : 'AI 分析详情'} open={Boolean(analysisPoint)} onCancel={() => setAnalysisPoint(null)} footer={null} width={760} destroyOnHidden>
      {selectedAnalysis && <div className="mindmap-analysis-detail">
        <div className="mindmap-analysis-meta"><Tag color="blue">已保存</Tag>{selectedAnalysis.updated_at && <span>更新时间：{selectedAnalysis.updated_at}</span>}<span>需求点 ID：{analysisPoint?.id}</span></div>
        <AiSections sections={sections.map((section) => ({ title: section.title, values: section.values.map(normalizeText) }))} />
        {!sections.length && selectedAnalysis.markdown && <div className="mindmap-analysis-markdown">{normalizeText(selectedAnalysis.markdown)}</div>}
        {!!selectedAnalysis.sources?.length && <section><h4>引用来源</h4><List size="small" dataSource={selectedAnalysis.sources} renderItem={(source) => <List.Item><div><strong>{source.title || source.source_id}</strong>{source.excerpt && <div>{source.excerpt}</div>}</div></List.Item>} /></section>}
      </div>}
    </Modal>
  </div>;
}

export default React.memo(MindMap);
