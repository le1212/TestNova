/**
 * 变高虚拟列表：只渲染视口附近的条目，行高由内容实测，供上千条目的长列表使用。
 * 未测量条目按 estimateHeight 占位，进入视口后实测替换；实测只影响占位总量，
 * 且视口上方行的高度变化会用滚动位置补偿，避免把用户正在看的内容推走。
 */
import type { ForwardedRef, ReactElement, ReactNode, Ref } from 'react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';

export type VirtualListHandle = {
  /** 把指定索引滚到视口（center 用于文档型列表的跳转定位）。 */
  scrollToIndex: (index: number, align?: 'start' | 'center') => void;
  scrollToTop: () => void;
};

type VirtualListProps<T> = {
  items: T[];
  /** 条目稳定键，需在列表生命周期内唯一，用于缓存实测行高。 */
  itemKey: (item: T) => string | number;
  /** 未测量条目的预估高度（px），影响未渲染区域的占位与跳转定位。 */
  estimateHeight: number;
  /** 视口上下额外渲染的条目数，避免快速滚动时出现空白。 */
  overscan?: number;
  className?: string;
  empty?: ReactNode;
  /**
   * 外部滚动容器（如抽屉 body）。传入后列表只负责占位与渲染，滚动条由该容器提供，
   * 用于「列表上方还有筛选/告警、下方还有复核结果」的长页面，避免抽屉里再套一层滚动。
   */
  scrollParent?: HTMLElement | null;
  renderItem: (item: T, index: number) => ReactNode;
};

type VirtualRowProps = {
  index: number;
  top: number;
  observe: (element: HTMLElement) => void;
  unobserve: (element: HTMLElement) => void;
  children: ReactNode;
};

function VirtualRow({ index, top, observe, unobserve, children }: VirtualRowProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    observe(element);
    return () => unobserve(element);
  }, [observe, unobserve]);
  return (
    <div
      ref={ref}
      data-index={index}
      style={{ position: 'absolute', top, left: 0, right: 0 }}
    >
      {children}
    </div>
  );
}

function VirtualListInner<T>(props: VirtualListProps<T>, ref: ForwardedRef<VirtualListHandle>) {
  const { items, itemKey, estimateHeight, overscan = 4, className, empty, scrollParent = null, renderItem } = props;
  const outerRef = useRef<HTMLDivElement>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const heightsRef = useRef(new Map<string | number, number>());
  const scrollTopRef = useRef(0);
  const scrollParentRef = useRef<HTMLElement | null>(scrollParent);
  scrollParentRef.current = scrollParent;
  /** 外部滚动容器内列表顶部的偏移：scrollTop 需要换算成「列表内相对位置」。 */
  const listTopRef = useRef(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  // 行高实测后靠这个计数强制重算偏移表，它本身不参与布局计算。
  const [measureRevision, setMeasureRevision] = useState(0);

  const keys = useMemo(() => items.map(itemKey), [items, itemKey]);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const estimateHeightRef = useRef(estimateHeight);
  estimateHeightRef.current = estimateHeight;

  const layout = useMemo(() => {
    const offsets = new Array<number>(items.length);
    let total = 0;
    for (let index = 0; index < items.length; index += 1) {
      offsets[index] = total;
      total += heightsRef.current.get(keys[index]) ?? estimateHeight;
    }
    return { offsets, total };
  }, [keys, estimateHeight, measureRevision]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  /** 外部滚动容器的 scrollTop 换算成列表内相对位置；容器在列表上方有padding/告警时不能直接用。 */
  const syncScrollTop = useCallback(() => {
    const scroller = scrollParentRef.current;
    if (!scroller) return;
    const next = Math.max(0, scroller.scrollTop - listTopRef.current);
    scrollTopRef.current = next;
    setScrollTop(next);
  }, []);

  const measureScrollParent = useCallback(() => {
    const scroller = scrollParentRef.current;
    const root = outerRef.current;
    if (!scroller || !root) return;
    const rootRect = root.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    listTopRef.current = rootRect.top - scrollerRect.top + scroller.scrollTop;
    syncScrollTop();
  }, [syncScrollTop]);

  const onResize = useCallback((entries: ResizeObserverEntry[]) => {
    let changed = false;
    let deltaAbove = 0;
    for (const entry of entries) {
      const element = entry.target as HTMLElement;
      const index = Number(element.dataset.index);
      if (!Number.isInteger(index) || index < 0) continue;
      const key = keysRef.current[index];
      if (key === undefined) continue;
      const height = entry.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight;
      if (!height) continue;
      const previous = heightsRef.current.get(key) ?? estimateHeightRef.current;
      if (Math.abs(previous - height) < 0.5) continue;
      heightsRef.current.set(key, height);
      changed = true;
      // 视口上方的行变高/变矮会把用户正在看的内容推走，用滚动位置抵消这段位移。
      if (layoutRef.current.offsets[index] + previous <= scrollTopRef.current) deltaAbove += height - previous;
    }
    if (!changed) return;
    const scroller = scrollParentRef.current ?? outerRef.current;
    if (deltaAbove && scroller) {
      scroller.scrollTop += deltaAbove;
      if (scrollParentRef.current) syncScrollTop();
      else {
        scrollTopRef.current = scroller.scrollTop;
        setScrollTop(scroller.scrollTop);
      }
    }
    setMeasureRevision((value) => value + 1);
  }, [syncScrollTop]);

  const observe = useCallback((element: HTMLElement) => {
    if (!observerRef.current) observerRef.current = new ResizeObserver(onResize);
    observerRef.current.observe(element);
  }, [onResize]);

  const unobserve = useCallback((element: HTMLElement) => {
    observerRef.current?.unobserve(element);
  }, []);

  useEffect(() => () => observerRef.current?.disconnect(), []);

  useLayoutEffect(() => {
    const scroller = scrollParent ?? outerRef.current;
    if (!scroller) return;
    const measure = () => {
      setViewportHeight(scroller.clientHeight);
      if (scrollParent) measureScrollParent();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    // 外部模式下列表总高度变化会改变自身在容器里的占位，重新换算列表起点。
    if (scrollParent && outerRef.current) observer.observe(outerRef.current);
    return () => observer.disconnect();
  }, [scrollParent, measureScrollParent]);

  // 外部滚动容器不经过 React 的 onScroll，直接挂原生监听（passive，避免阻塞滚动）。
  useEffect(() => {
    if (!scrollParent) return;
    scrollParent.addEventListener('scroll', syncScrollTop, { passive: true });
    return () => scrollParent.removeEventListener('scroll', syncScrollTop);
  }, [scrollParent, syncScrollTop]);

  // 数据集变短后浏览器会把 scrollTop 夹到合法范围；原处于底部时跟随总高度增长，
  // 否则行高实测使列表变长后最后一行会被挤出视口、看起来「滚不到底」。
  // 容器尚未布局时 scrollHeight/clientHeight 都不可信，只记录可信的 max；
  // scrollTop 为 0 时永远不算贴底，避免从空列表恢复时被误判。
  const lastMaxRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    // 外部容器的 scrollHeight 还包含列表之后的复核结果，不能用它判断列表是否贴底。
    if (scrollParent) return;
    const outer = outerRef.current;
    if (!outer) return;
    const laidOut = outer.clientHeight > 0;
    const max = Math.max(0, outer.scrollHeight - outer.clientHeight);
    const previousMax = lastMaxRef.current;
    const atBottom = laidOut
      && previousMax !== null
      && scrollTopRef.current > 0
      && scrollTopRef.current >= previousMax - 2;
    const next = atBottom ? max : Math.min(scrollTopRef.current, max);
    if (next !== scrollTopRef.current) {
      outer.scrollTop = next;
      scrollTopRef.current = next;
      setScrollTop(next);
    }
    if (laidOut) lastMaxRef.current = max;
  }, [layout.total, scrollParent]);

  const startIndex = useMemo(() => {
    if (!items.length) return 0;
    const limit = Math.max(0, scrollTop - overscan * estimateHeight);
    let low = 0;
    let high = items.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (layout.offsets[middle] <= limit) low = middle;
      else high = middle - 1;
    }
    return Math.max(0, low - overscan);
  }, [items.length, scrollTop, overscan, estimateHeight, layout.offsets]);

  const endIndex = useMemo(() => {
    const limit = scrollTop + (viewportHeight || estimateHeight * 10) + overscan * estimateHeight;
    let index = startIndex;
    while (index < items.length && layout.offsets[index] < limit) index += 1;
    return Math.min(items.length, index + overscan);
  }, [startIndex, items.length, scrollTop, viewportHeight, overscan, estimateHeight, layout.offsets]);

  useImperativeHandle(ref, () => ({
    scrollToIndex(index, align = 'start') {
      const scroller = scrollParentRef.current ?? outerRef.current;
      if (!scroller || !items.length) return;
      const target = Math.max(0, Math.min(items.length - 1, index));
      const offset = layoutRef.current.offsets[target] ?? 0;
      const centered = align === 'center'
        ? offset - Math.max(0, (scroller.clientHeight - estimateHeightRef.current) / 2)
        : offset;
      const base = scrollParentRef.current ? listTopRef.current : 0;
      scroller.scrollTop = Math.max(0, base + centered);
      if (scrollParentRef.current) syncScrollTop();
      else {
        scrollTopRef.current = scroller.scrollTop;
        setScrollTop(scroller.scrollTop);
      }
    },
    scrollToTop() {
      const scroller = scrollParentRef.current ?? outerRef.current;
      if (!scroller) return;
      scroller.scrollTop = scrollParentRef.current ? listTopRef.current : 0;
      if (scrollParentRef.current) syncScrollTop();
      else {
        scrollTopRef.current = 0;
        setScrollTop(0);
      }
    },
  }), [items.length, syncScrollTop]);

  const onScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    scrollTopRef.current = event.currentTarget.scrollTop;
    setScrollTop(event.currentTarget.scrollTop);
  }, []);

  const rows = items.slice(startIndex, endIndex).map((item, offset) => {
    const index = startIndex + offset;
    return (
      <VirtualRow
        key={keys[index]}
        index={index}
        top={layout.offsets[index]}
        observe={observe}
        unobserve={unobserve}
      >
        {renderItem(item, index)}
      </VirtualRow>
    );
  });

  if (scrollParent) {
    return (
      <div
        ref={outerRef}
        className={className}
        style={items.length ? { position: 'relative', height: layout.total } : undefined}
      >
        {items.length ? rows : empty}
      </div>
    );
  }

  return (
    <div ref={outerRef} className={className} onScroll={onScroll}>
      {items.length ? (
        <div style={{ position: 'relative', height: layout.total }}>
          {rows}
        </div>
      ) : empty}
    </div>
  );
}

export const VirtualList = forwardRef(VirtualListInner) as <T>(
  props: VirtualListProps<T> & { ref?: Ref<VirtualListHandle> }
) => ReactElement;

