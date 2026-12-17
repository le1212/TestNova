/**
 * rAF 自绘平滑滚动：内嵌浏览器/部分视图不执行 scrollTo 的 behavior:'smooth'（实测原地不动，
 * 目录跳转会完全失效），自绘动画在所有环境表现一致。只写 scrollTop 不读几何（阅读器滚动性能约定）；
 * reduced-motion 用户与连续跳转（前一次未完成）直接落到目标位。
 */
const scrollTweens = new WeakMap<HTMLElement, number>();

export function animateScrollTo(scroller: HTMLElement, top: number, duration = 320): void {
  const previous = scrollTweens.get(scroller);
  if (previous) window.cancelAnimationFrame(previous);
  const from = scroller.scrollTop;
  const distance = top - from;
  if (Math.abs(distance) < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    scroller.scrollTop = top;
    scrollTweens.delete(scroller);
    return;
  }
  // 长距离按 ~3px/ms 限速（上限 900ms）：固定时长滚动上万像素时每帧跳上千像素，
  // 新暴露内容来不及栅格化，动画会肉眼可见地一顿一顿；限速后每帧位移稳定才顺滑。
  const ms = Math.max(duration, Math.min(900, Math.abs(distance) / 3));
  // 长距离用 easeInOut 消掉 easeOut 起步瞬间的速度尖峰（最卡的帧往往在第一帧）
  const ease = Math.abs(distance) > 1500
    ? (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
    : (t: number) => 1 - Math.pow(1 - t, 3);
  const start = performance.now();
  const step = (now: number) => {
    const progress = Math.min(1, (now - start) / ms);
    scroller.scrollTop = Math.round(from + distance * ease(progress));
    if (progress < 1) scrollTweens.set(scroller, window.requestAnimationFrame(step));
    else scrollTweens.delete(scroller);
  };
  scrollTweens.set(scroller, window.requestAnimationFrame(step));
}
