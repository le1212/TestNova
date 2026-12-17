/** 原型画布：缩放工具栏 + 拖拽平移画布（状态由查看器注入）。 */
import type { PointerEvent, RefObject, SyntheticEvent } from 'react';
import { Button, Empty, Tag, Tooltip } from 'antd';
import { ExpandOutlined, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons';
import { SOURCE_LABEL } from '../config/labels';
import { boardImageUrl } from '../lib/boardImage';
import type { PrototypeBoard, PrototypeRow } from '../types';

interface PrototypeCanvasProps {
  selectedBoard: PrototypeBoard | null;
  activePrototype: PrototypeRow | null;
  activeId: number | null;
  scale: number;
  offset: { x: number; y: number };
  natural: { w: number; h: number } | null;
  canvasRef: RefObject<HTMLDivElement>;
  onZoom: (_factor: number) => void;
  onFit: () => void;
  onReset: () => void;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  onImageLoad: (event: SyntheticEvent<HTMLImageElement>) => void;
}

export default function PrototypeCanvas({
  selectedBoard,
  activePrototype,
  activeId,
  scale,
  offset,
  natural,
  canvasRef,
  onZoom,
  onFit,
  onReset,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onImageLoad,
}: PrototypeCanvasProps) {
  return (
    <section className="proto-canvas-pane">
      <div className="proto-canvas-toolbar">
        <span className="proto-canvas-title" title={selectedBoard?.name}>
          {selectedBoard ? selectedBoard.name : activePrototype ? activePrototype.name : '未选择画板'}
        </span>
        {activePrototype?.version_label && <Tag>{activePrototype.version_label}</Tag>}
        <Tag>{SOURCE_LABEL[activePrototype?.source_type || 'xdpacks']}</Tag>
        <Button size="small" icon={<ZoomInOutlined />} disabled={!selectedBoard} onClick={() => onZoom(1.25)} />
        <span className="proto-canvas-zoom">{Math.round(scale * 100)}%</span>
        <Button size="small" icon={<ZoomOutOutlined />} disabled={!selectedBoard} onClick={() => onZoom(1 / 1.25)} />
        <Button size="small" icon={<ExpandOutlined />} disabled={!selectedBoard} onClick={onFit}>适应</Button>
        <Tooltip title="按原始像素显示（滚轮可缩放，拖拽可平移）">
          <Button size="small" disabled={!selectedBoard} onClick={onReset}>1:1</Button>
        </Tooltip>
      </div>
      <div
        className="proto-canvas"
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {selectedBoard && activeId ? (
          <div className="proto-canvas-stage" style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}>
            <img
              className="proto-canvas-img"
              src={boardImageUrl(activeId, selectedBoard, false)}
              alt={selectedBoard.name}
              draggable={false}
              style={natural ? { width: Math.round(natural.w * scale), height: Math.round(natural.h * scale) } : undefined}
              onLoad={onImageLoad}
            />
          </div>
        ) : (
          <div className="proto-canvas-empty">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择左侧画板查看原型" />
          </div>
        )}
      </div>
    </section>
  );
}
