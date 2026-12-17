/** 防抖服务端搜索：定时器、请求序号与卸载清理集中在此，过期响应不会覆盖最新结果。 */
import { useEffect, useRef, useState } from 'react';

interface Options<T> {
  search: (keyword: string) => Promise<T>;
  onResult: (result: T | null) => void;
  onError?: () => void;
  delayMs?: number;
}

export function useDebouncedSearch<T>(options: Options<T>): { run: (keyword: string) => void; searching: boolean } {
  const latest = useRef(options);
  latest.current = options;
  const timer = useRef<number | null>(null);
  const requestId = useRef(0);
  const [searching, setSearching] = useState(false);

  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
    requestId.current += 1;
  }, []);

  const run = (raw: string) => {
    const keyword = raw.trim();
    if (timer.current) window.clearTimeout(timer.current);
    const id = ++requestId.current;
    if (!keyword) {
      setSearching(false);
      latest.current.onResult(null);
      return;
    }
    timer.current = window.setTimeout(async () => {
      setSearching(true);
      try {
        const result = await latest.current.search(keyword);
        if (id === requestId.current) latest.current.onResult(result);
      } catch {
        if (id === requestId.current) latest.current.onError?.();
      } finally {
        if (id === requestId.current) setSearching(false);
      }
    }, latest.current.delayMs ?? 300);
  };

  return { run, searching };
}
