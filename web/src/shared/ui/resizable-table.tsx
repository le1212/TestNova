/** 支持指针拖拽调整列宽，并使用动画帧节流的 Ant Design 表格封装。 */
import { Table } from 'antd';
import type { TableProps } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

type ResizableTableProps = TableProps<any> & {
  shellClassName?: string;
  shellStyle?: CSSProperties;
};

export function ResizableTable({ columns = [], shellClassName, shellStyle, ...props }: ResizableTableProps) {
  const [widths, setWidths] = useState<Record<string, number>>({});
  const widthsRef = useRef<Record<string, number>>({});
  const resizing = useRef<{ key: string; startX: number; startWidth: number } | null>(null);
  const pendingWidth = useRef<{ key: string; width: number } | null>(null);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    // 将连续的指针移动合并到动画帧中，避免拖动时频繁触发渲染。
    const flushWidth = () => {
      frame.current = null;
      const pending = pendingWidth.current;
      if (!pending) return;
      pendingWidth.current = null;
      const next = { ...widthsRef.current, [pending.key]: pending.width };
      widthsRef.current = next;
      setWidths(next);
    };
    const onMouseMove = (event: MouseEvent) => {
      const current = resizing.current;
      if (!current) return;
      pendingWidth.current = {
        key: current.key,
        width: Math.max(72, current.startWidth + event.clientX - current.startX),
      };
      if (frame.current === null) frame.current = window.requestAnimationFrame(flushWidth);
    };
    const finishResize = () => {
      if (frame.current !== null) {
        window.cancelAnimationFrame(frame.current);
        flushWidth();
      }
      resizing.current = null;
      document.body.classList.remove('table-column-resizing');
    };
    const onPointerMove = (event: PointerEvent) => onMouseMove(event);
    const onPointerUp = () => finishResize();
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', finishResize);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', finishResize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    };
  }, []);

  const resizableColumns = useMemo(() => columns.map((column: any, index: number) => {
    const key = String(column.key || column.dataIndex || `column-${index}`);
    const originalHeaderCell = column.onHeaderCell;
    return {
      ...column,
      key,
      width: widths[key] || column.width,
      onHeaderCell: (headerColumn: any) => {
        const original = originalHeaderCell?.(headerColumn) || {};
        return {
          ...original,
          className: `${original.className || ''} resizable-header-cell`.trim(),
          onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
            const bounds = event.currentTarget.getBoundingClientRect();
            if (event.clientX < bounds.right - 24 || resizing.current) {
              original.onPointerDown?.(event);
              return;
            }
            resizing.current = {
              key,
              startX: event.clientX,
              startWidth: widthsRef.current[key] || headerColumn.width || bounds.width,
            };
            document.body.classList.add('table-column-resizing');
            event.preventDefault();
            event.currentTarget.setPointerCapture?.(event.pointerId);
          },
          onMouseDown: (event: React.MouseEvent<HTMLElement>) => {
            if (resizing.current) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            if (event.clientX < bounds.right - 24) {
              original.onMouseDown?.(event);
              return;
            }
            resizing.current = {
              key,
              startX: event.clientX,
              startWidth: widthsRef.current[key] || headerColumn.width || bounds.width,
            };
            document.body.classList.add('table-column-resizing');
            event.preventDefault();
          },
        };
      },
    };
  }), [columns, widths]);

  return (
    <div className={`global-table-shell${shellClassName ? ` ${shellClassName}` : ''}`} style={shellStyle}>
      <Table {...props} tableLayout={props.tableLayout || 'fixed'} columns={resizableColumns} />
    </div>
  );
}
