/** 右下角悬浮「回到顶部」按钮：滚动超过 threshold 淡入、回到顶部淡出；点击走 rAF 平滑滚动（内嵌浏览器兼容）。 */
import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { VerticalAlignTopOutlined } from '@ant-design/icons';
import { animateScrollTo } from '../lib/scroll';

interface ScrollTopFabProps {
  /** 滚动容器 ref（组件挂载时读取 current，惰性赋值也适用） */
  scrollerRef: RefObject<HTMLElement | null>;
  /** 滚动超过该距离才淡入 */
  threshold?: number;
  className?: string;
}

export function ScrollTopFab({ scrollerRef, threshold = 240, className }: ScrollTopFabProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onScroll = () => setVisible(scroller.scrollTop > threshold);
    onScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [scrollerRef, threshold]);

  return (
    <button
      type="button"
      className={`scroll-top-fab${visible ? ' is-visible' : ''}${className ? ` ${className}` : ''}`}
      onClick={() => { if (scrollerRef.current) animateScrollTo(scrollerRef.current, 0); }}
      aria-label="回到顶部"
      title="回到顶部"
    >
      <VerticalAlignTopOutlined />
    </button>
  );
}
