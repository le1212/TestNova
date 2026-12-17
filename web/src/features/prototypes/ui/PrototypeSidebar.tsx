/** 原型查看器侧栏：原型选择、画板检索/列表与需求章节绑定（纯展示，状态由查看器注入）。 */
import { useState } from 'react';
import { Button, Empty, Input, Select, Space, Spin, Tooltip } from 'antd';
import { FileTextOutlined, LinkOutlined, PlusOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import type { ReaderSection } from '../../../entities/requirement';
import ProtoConsistencyPanel from '../ProtoConsistencyPanel';
import type { PrototypeBoard, PrototypeRow, PrototypeViewerProps } from '../types';
import { boardImageUrl } from '../lib/boardImage';

interface SidebarLinkRow {
  id: number;
  requirement_id: number;
  prototype_id: number;
  prototype_name: string;
  board_id: number | null;
  board_name: string;
  section_id: string;
  section_title: string;
  drifted: number;
}

interface PrototypeSidebarProps {
  loading: boolean;
  prototypes: PrototypeRow[];
  activeId: number | null;
  onSelectPrototype: (id: number) => void;
  onReloadPrototypes: () => void;
  activePrototype: PrototypeRow | null;
  onDraftOpen: () => void;
  onOpenLink: (row: PrototypeRow) => void;
  keyword: string;
  onKeywordChange: (value: string) => void;
  boardsLoading: boolean;
  filteredBoards: PrototypeBoard[];
  boards: PrototypeBoard[];
  selectedBoard: PrototypeBoard | null;
  onSelectBoard: (board: PrototypeBoard) => void;
  requirement?: PrototypeViewerProps['requirement'];
  boundBoardIds: Set<number>;
  bindSectionId?: string;
  onBindSectionChange: (value?: string) => void;
  sectionOptions: Array<{ value: string; label: string }>;
  onBind: () => void;
  activeBindings: SidebarLinkRow[];
  isDrifted: (link: SidebarLinkRow) => boolean;
  repairId: number | null;
  repairSectionId?: string;
  onRepairStart: (link: SidebarLinkRow) => void;
  onRepairSectionChange: (value?: string) => void;
  onRepairSave: (link: SidebarLinkRow) => void;
  onRepairCancel: () => void;
  onUnbind: (id: number) => void;
  sections?: ReaderSection[] | null;
  boardCountLabel: (row: PrototypeRow) => string;
}

export default function PrototypeSidebar({
  loading,
  prototypes,
  activeId,
  onSelectPrototype,
  onReloadPrototypes,
  activePrototype,
  onDraftOpen,
  onOpenLink,
  keyword,
  onKeywordChange,
  boardsLoading,
  filteredBoards,
  boards,
  selectedBoard,
  onSelectBoard,
  requirement,
  boundBoardIds,
  bindSectionId,
  onBindSectionChange,
  sectionOptions,
  onBind,
  activeBindings,
  isDrifted,
  repairId,
  repairSectionId,
  onRepairStart,
  onRepairSectionChange,
  onRepairSave,
  onRepairCancel,
  onUnbind,
  sections,
  boardCountLabel,
}: PrototypeSidebarProps) {
  return (
      <aside className="proto-side">
        <div className="proto-proto-picker">
          <Select
            style={{ width: '100%' }}
            placeholder={loading ? '加载原型…' : '选择原型'}
            value={activeId ?? undefined}
            onChange={(value) => onSelectPrototype(value)}
            notFoundContent={loading ? <Spin size="small" /> : '该项目还没有原型，请到「原型库」导入'}
            options={prototypes.map((row) => ({
              value: row.id,
              label: `${row.name}（${boardCountLabel(row)}${row.version_label ? ` · ${row.version_label}` : ''}）`,
            }))}
          />
          <Tooltip title="刷新原型列表">
            <Button className="proto-reload-btn" type="text" icon={<ReloadOutlined />} onClick={onReloadPrototypes} />
          </Tooltip>
        </div>
        {activePrototype && activePrototype.source_type !== 'link' && activePrototype.source_type !== 'source' && (
          <Button
            block
            className="proto-draft-btn"
            icon={<FileTextOutlined />}
            onClick={onDraftOpen}
          >
            AI 生成需求文档
          </Button>
        )}
        {activePrototype?.source_type === 'link' ? (
          <div className="proto-board-list">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Space direction="vertical" size={8}>
                  <span>在线链接原型：{activePrototype.link_url}</span>
                  <Button type="primary" size="small" icon={<LinkOutlined />} onClick={() => onOpenLink(activePrototype)}>
                    新标签页打开
                  </Button>
                </Space>
              }
            />
          </div>
        ) : (
          <>
            <Input
              className="proto-board-search"
              placeholder="检索画板名称"
              allowClear
              prefix={<SearchOutlined />}
              value={keyword}
              onChange={(event) => onKeywordChange(event.target.value)}
            />
            <div className="proto-board-list">
              {boardsLoading ? (
                <div style={{ display: 'grid', placeItems: 'center', padding: 24 }}><Spin /></div>
              ) : filteredBoards.length ? (
                filteredBoards.map((board) => (
                  <button
                    key={board.id}
                    type="button"
                    className={`proto-board-item${selectedBoard?.id === board.id ? ' is-active' : ''}`}
                    onClick={() => {
                      onSelectBoard(board);
                    }}
                    title={board.name}
                  >
                    <BoardThumb prototypeId={activeId!} board={board} />
                    <span className="proto-board-text">
                      <span className="proto-board-name">{board.name}</span>
                      <span className="proto-board-meta">
                        {board.width > 0 ? `${board.width}×${board.height}` : '尺寸未知'}
                      </span>
                    </span>
                    {requirement && boundBoardIds.has(board.id) && <span className="proto-board-bound">已绑定</span>}
                  </button>
                ))
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={boards.length ? '没有匹配的画板' : '该原型暂无画板'} />
              )}
            </div>
          </>
        )}

        {requirement && activePrototype && activePrototype.source_type !== 'link' && (
          <div className="proto-bind-panel">
            <span className="proto-bind-title">绑定到《{activePrototype.name}》当前画板</span>
            <div className="proto-bind-row">
              <Select
                style={{ flex: 1, minWidth: 0 }}
                placeholder="选择章节（留空 = 整份文档）"
                allowClear
                showSearch
                optionFilterProp="label"
                value={bindSectionId}
                onChange={onBindSectionChange}
                options={sectionOptions}
              />
              <Button
                type="primary"
                icon={<PlusOutlined />}
                disabled={!selectedBoard}
                onClick={onBind}
              >
                绑定
              </Button>
            </div>
            {activeBindings.length > 0 && (
              <div className="proto-bind-list">
                {activeBindings.map((link) => {
                  const drifted = isDrifted(link);
                  return (
                    <div key={link.id} className="proto-bind-item">
                      <div className="proto-bind-item-text">
                        <div className="proto-bind-item-name" title={link.board_name}>{link.board_name}</div>
                        <div className="proto-bind-item-section" title={link.section_title}>
                          {link.section_id ? link.section_title : '整份文档'}
                        </div>
                      </div>
                      {drifted && (
                        <Tooltip title="需求原文已变更，章节快照与当前解析结果不一致，点击重新选择章节">
                          <span
                            className="proto-drift-tag"
                            role="button"
                            onClick={() => {
                              onRepairStart(link);
                            }}
                          >
                            漂移
                          </span>
                        </Tooltip>
                      )}
                      {repairId === link.id ? (
                        <Space size={4}>
                          <Select
                            style={{ width: 180 }}
                            size="small"
                            showSearch
                            optionFilterProp="label"
                            value={repairSectionId}
                            onChange={onRepairSectionChange}
                            options={sectionOptions}
                            placeholder="选择新章节"
                          />
                          <Button size="small" type="primary" onClick={() => onRepairSave(link)}>保存</Button>
                          <Button size="small" onClick={onRepairCancel}>取消</Button>
                        </Space>
                      ) : (
                        <Button size="small" type="link" danger onClick={() => onUnbind(link.id)}>解绑</Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {sections && sections.length > 0 && (
              <ProtoConsistencyPanel requirementId={requirement.id} prototypeId={activeId} sections={sections} links={activeBindings} />
            )}
          </div>
        )}
      </aside>
  );
}

function BoardThumb({ prototypeId, board }: { prototypeId: number; board: PrototypeBoard }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="proto-thumb-fallback" aria-hidden="true" />;
  return (
    <img
      className="proto-board-thumb"
      src={boardImageUrl(prototypeId, board, true)}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

