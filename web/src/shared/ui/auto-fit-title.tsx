import { useLayoutEffect, useRef, useState } from 'react';

const MIN_FONT_SIZE = 13;
const MAX_FONT_SIZE = 21;
const FONT_SIZES = Array.from({ length: MAX_FONT_SIZE - MIN_FONT_SIZE + 1 }, (_, index) => MAX_FONT_SIZE - index);

type FitState = { fontSize: number; mode: 'one' | 'two' | 'free' };

/**
 * 标题自适应：从 MAX 字号向下逐档实测折行行数（测量副本按容器宽度 normal 折行、
 * 数 scrollHeight ÷ 行高，行首禁则等浏览器真实行为都包含在内），找到能单行放下的
 * 最大字号；单行放不下时退而求其次取两行内放下的最大字号（line-clamp 收口），
 * 连两行都放不下的极窄容器回退自由换行。不截断内容。
 * 容器宽度变化（窗口缩放、布局折叠）经 ResizeObserver 重算。
 */
export function AutoFitTitle({ text, className = '' }: { text: string; className?: string }) {
  const boxRef = useRef<HTMLHeadingElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<FitState>({ fontSize: MAX_FONT_SIZE, mode: 'one' });

  useLayoutEffect(() => {
    const box = boxRef.current;
    const measure = measureRef.current;
    if (!box || !measure) return;
    let frame = 0;
    const compute = (defer = false) => {
      cancelAnimationFrame(frame);
      const run = () => {
        const available = box.clientWidth;
        if (!available) return;
        const linesAt = (size: number) => {
          measure.style.fontSize = `${size}px`;
          measure.style.width = `${available}px`;
          const lineHeight = parseFloat(getComputedStyle(measure).lineHeight) || size * 1.35;
          return Math.max(1, Math.round(measure.scrollHeight / lineHeight));
        };
        // 单行优先（用户契约「尽可能一行」）：字号递减行数单调不增，首个命中即最大可行字号；
        // 单行无解再找两行内最大字号（line-clamp 收口）；极窄容器两行也无解时自由换行兜底。
        // 实测折行已包含行首禁则等浏览器真实行为，9 档以内每档一次布局读，成本可忽略。
        const oneLineSize = FONT_SIZES.find((size) => linesAt(size) <= 1);
        const twoLineSize = oneLineSize ? undefined : FONT_SIZES.find((size) => linesAt(size) <= 2);
        const next: FitState = oneLineSize
          ? { fontSize: oneLineSize, mode: 'one' }
          : twoLineSize
            ? { fontSize: twoLineSize, mode: 'two' }
            : { fontSize: MIN_FONT_SIZE, mode: 'free' };
        setFit((prev) => (prev.fontSize === next.fontSize && prev.mode === next.mode ? prev : next));
      };
      // 首算同步（useLayoutEffect 内、绘制前），避免首帧闪出未拟合字号；仅 ResizeObserver 回调节流
      if (defer) frame = requestAnimationFrame(run);
      else run();
    };
    compute();
    const observer = new ResizeObserver(() => compute(true));
    observer.observe(box);
    // webfont 晚于首帧就位时字宽会变，加载完成后重算一次
    document.fonts?.ready.then(() => compute()).catch(() => undefined);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [text]);

  return (
    <h1
      ref={boxRef}
      className={`autofit-title${className ? ` ${className}` : ''}${fit.mode === 'two' ? ' is-two-lines' : ''}`}
      style={{ fontSize: fit.fontSize, whiteSpace: fit.mode === 'one' ? 'nowrap' : undefined }}
    >
      <span ref={measureRef} aria-hidden="true" className="autofit-measure">{text}</span>
      {text}
    </h1>
  );
}
