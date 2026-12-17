/**
 * 用例详情页导航弹层（对标 Jira issue navigator 范式）：
 * 位置数字可点击展开当前筛选序列的完整列表，支持关键词本地过滤、键盘上下选择、
 * 编号/ID 直跳；与「上一条/下一条」共用同一数据源，顺序一致。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Input, Popover, Tag, Empty, Spin } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { PRIORITY_MAP } from '../../../shared/config/priority';
import { CASE_STATUS_MAP } from '../../../entities/case';
import { VirtualList } from '../../../shared/ui';
import { useCaseNavigationItems } from '../model/useCaseNavigationItems';
import type { CaseNavItem } from '../api/navigationClient';

interface CaseNavPopoverProps {
  /** 当前项目 ID：决定 nav-list 请求参数 */
  projectId: number;
  /** 当前用例 ID（高亮与禁点） */
  currentId: number;
  /** 命中跳转：父组件 navigate 到 /cases/:id */
  onJump: (id: number) => void;
  /** 筛选来源：from=cases 时沿用用例库筛选，否则全量 */
  fromCases: boolean;
  /** 当前用例匹配结果序列时允许打开 */
  enabled?: boolean;
  /** 用例库筛选状态（与 caseFilterQueryParams 同源） */
  filters: Record<string, any> | null | undefined;
  /** 触发器（位置数字），由父组件渲染 */
  children: React.ReactNode;
}

/** 编号/ID 输入解析：纯数字按内部 id，含字母按编号后缀（如 005021）或完整编号匹配。 */
function parseJumpInput(value: string, items: CaseNavItem[]): CaseNavItem | null {
  const text = value.trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    const id = Number(text);
    return items.find((item) => item.id === id) || null;
  }
  const upper = text.toUpperCase();
  const byFull = items.find((item) => (item.external_id || '').toUpperCase() === upper);
  if (byFull) return byFull;
  // 编号尾部数字段（XCSB-LOGIN-005021 → 005021）唯一命中才跳，避免歧义
  const tail = (text.split('-').pop() || '').toUpperCase();
  if (/^\d+$/.test(tail)) {
    const hits = items.filter((item) => (item.external_id || '').toUpperCase().endsWith(`-${tail}`));
    if (hits.length === 1) return hits[0];
  }
  return null;
}

export default function CaseNavPopover({ projectId, currentId, onJump, fromCases, filters, enabled = true, children }: CaseNavPopoverProps) {
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const previousScopeRef = useRef({ projectId, fromCases, open });
  const { items, loading } = useCaseNavigationItems({ open: open && enabled, projectId, fromCases, filters });

  useEffect(() => {
    const scopeChanged = previousScopeRef.current.projectId !== projectId
      || previousScopeRef.current.fromCases !== fromCases;
    if (open && (!previousScopeRef.current.open || scopeChanged)) setKeyword('');
    if (!enabled) setOpen(false);
    previousScopeRef.current = { projectId, fromCases, open: open && enabled };
  }, [open, projectId, fromCases, enabled]);

  /** 本地过滤：编号/标题/模块即时匹配，不再发请求 */
  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return items;
    return items.filter((item) =>
      (item.external_id || '').toLowerCase().includes(kw)
      || item.title.toLowerCase().includes(kw)
      || (item.module_name || '').toLowerCase().includes(kw)
    );
  }, [items, keyword]);

  /** 打开与过滤变化时定位到当前用例行 */
  const currentIndex = filtered.findIndex((item) => item.id === currentId);
  useEffect(() => {
    if (!open) return;
    setActiveIndex(currentIndex >= 0 ? currentIndex : 0);
  }, [open, currentIndex, filtered.length]);

  const jumpTo = (id: number) => {
    if (id === currentId) {
      setOpen(false);
      return;
    }
    setOpen(false);
    onJump(id);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!filtered.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, filtered.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = filtered[activeIndex];
      if (target) jumpTo(target.id);
    }
  };

  /** 活动行进入视口：直接滚动容器按固定行高计算 */
  useEffect(() => {
    const container = listRef.current;
    if (!open || !container || !filtered.length) return;
    const ROW_HEIGHT = 44;
    const top = activeIndex * ROW_HEIGHT;
    if (top < container.scrollTop) container.scrollTop = top;
    else if (top + ROW_HEIGHT > container.scrollTop + container.clientHeight) {
      container.scrollTop = top + ROW_HEIGHT - container.clientHeight;
    }
  }, [activeIndex, open, filtered.length]);

  const jumpInput = useMemo(() => {
    if (!keyword.trim()) return null;
    return parseJumpInput(keyword, items);
  }, [keyword, items]);

  const content = (
    <div className="case-nav-popover" onKeyDown={onKeyDown}>
      <Input
        className="case-nav-popover-search"
        allowClear
        prefix={<SearchOutlined />}
        placeholder="过滤编号 / 标题 / 模块，或输入编号、ID 回车跳转"
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        autoFocus
      />
      {jumpInput && (
        <button type="button" className="case-nav-popover-jump" onClick={() => jumpTo(jumpInput.id)}>
          跳转到 {jumpInput.external_id || `#${jumpInput.id}`}：{jumpInput.title}
        </button>
      )}
      <div className="case-nav-popover-list" ref={listRef}>
        {loading ? (
          <div className="case-nav-popover-loading"><Spin size="small" /></div>
        ) : filtered.length ? (
          <VirtualList
            items={filtered}
            itemKey={(item) => item.id}
            estimateHeight={44}
            overscan={8}
            renderItem={(item) => {
              const isCurrent = item.id === currentId;
              return (
                <button
                  type="button"
                  className={`case-nav-popover-row${isCurrent ? ' is-current' : ''}${filtered[activeIndex]?.id === item.id ? ' is-active' : ''}`}
                  onClick={() => jumpTo(item.id)}
                >
                  <span className="case-nav-popover-no">{item.external_id || `#${item.id}`}</span>
                  <span className="case-nav-popover-title">{item.title}</span>
                  <span className="case-nav-popover-meta">
                    {item.module_name && <span className="case-nav-popover-module">{item.module_name}</span>}
                    <Tag color={PRIORITY_MAP[item.priority]} className="case-nav-popover-tag">{item.priority}</Tag>
                    <Tag className="case-nav-popover-tag">{CASE_STATUS_MAP[item.status] || item.status}</Tag>
                  </span>
                </button>
              );
            }}
          />
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={items.length ? '无匹配项' : '当前范围没有用例'} />
        )}
      </div>
      <div className="case-nav-popover-foot">共 {items.length} 条{keyword.trim() ? ` · 匹配 ${filtered.length} 条` : ''} · ↑↓ 选择 · Enter 跳转</div>
    </div>
  );

  return (
    <Popover
      content={content}
      trigger={enabled ? 'click' : []}
      open={open && enabled}
      onOpenChange={(nextOpen) => setOpen(enabled && nextOpen)}
      placement="bottomRight"
      arrow={false}
      overlayClassName="case-nav-popover-overlay"
    >
      <span aria-disabled={!enabled}>{children}</span>
    </Popover>
  );
}
