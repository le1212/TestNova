/** 用例挑选表格：虚拟列表、勾选（含全选本页/全选匹配）与分页。 */
import type { ReactNode, RefObject } from 'react';
import { Spin } from 'antd';
import { ResizableTable } from '../../../shared/ui';
import type { PickerSelectionMode } from '../model/pickerData';
import type { PickerColumn } from './pickerColumns';

type PickerTableProps = {
  ready: boolean;
  loading: boolean;
  visibleRows: any[];
  columns: PickerColumn[];
  bodyHeight: number;
  verb: string;
  page: number;
  pageSize: number;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  selectedIds: number[];
  setExplicit: (ids: number[]) => void;
  setMode: (mode: PickerSelectionMode) => void;
  addableRows: any[];
  clearSelection: () => void;
  isSelectable: (row: any) => boolean;
  emptyText: ReactNode;
  tableWrapRef: RefObject<HTMLDivElement>;
};

export default function PickerTable({
  ready,
  loading,
  visibleRows,
  columns,
  bodyHeight,
  verb,
  page,
  pageSize,
  setPage,
  setPageSize,
  selectedIds,
  setExplicit,
  setMode,
  addableRows,
  clearSelection,
  isSelectable,
  emptyText,
  tableWrapRef,
}: PickerTableProps) {
  return (
    <div className="vcp-table-wrap" ref={tableWrapRef}>
      {ready ? <ResizableTable
        size="small"
        rowKey="id"
        virtual
        loading={loading}
        dataSource={visibleRows}
        columns={columns as any}
        scroll={{ y: bodyHeight }}
        rowClassName={(row: any) => (isSelectable(row) ? '' : 'vcp-row-joined')}
        rowSelection={{
          columnWidth: 44,
          selectedRowKeys: selectedIds,
          onChange: (keys) => { setMode('explicit'); setExplicit(keys as number[]); },
          preserveSelectedRowKeys: true,
          getCheckboxProps: (row: any) => ({ disabled: !isSelectable(row) }),
          selections: [
            {
              key: 'page',
              text: `全选本页（可${verb}）`,
              onSelect: () => {
                const start = (page - 1) * pageSize;
                const pageIds = visibleRows.slice(start, start + pageSize).filter(isSelectable).map((row) => row.id);
                setMode('explicit');
                setExplicit([...new Set([...selectedIds, ...pageIds])]);
              },
            },
            { key: 'matched', text: `全选匹配的 ${addableRows.length} 条`, onSelect: () => setMode('all') },
            { key: 'none', text: '清空选择', onSelect: clearSelection },
          ],
        }}
        pagination={{
          current: page,
          pageSize,
          showSizeChanger: true,
          pageSizeOptions: [20, 50, 100],
          showTotal: (total) => `共 ${total} 条`,
          onChange: (nextPage, nextPageSize) => {
            const changedSize = nextPageSize !== pageSize;
            setPageSize(nextPageSize);
            setPage(changedSize ? 1 : nextPage);
          },
        }}
        locale={{ emptyText }}
      /> : <div className="vcp-table-loading"><Spin /></div>}
    </div>
  );
}
