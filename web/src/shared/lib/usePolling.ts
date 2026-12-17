/** 固定间隔轮询：组件卸载或 enabled 关闭时自动停表。 */
import { useEffect, useRef } from 'react';

export function usePolling(callback: () => void, delayMs: number, enabled = true) {
  const saved = useRef(callback);
  saved.current = callback;
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => saved.current(), delayMs);
    return () => window.clearInterval(timer);
  }, [delayMs, enabled]);
}
