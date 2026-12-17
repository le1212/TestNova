/** 通知水位线轮询：定时器、指数退避、页面可见性暂停与请求互斥集中在此，UI 只消费快照。 */
import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import { pollNotifications } from '../api/notifications';
import type { NotificationCounts, NotificationItem } from '../../../features/notifications';

export interface NotificationPollSnapshot {
  unread: number;
  counts?: NotificationCounts;
  toastEnabled?: boolean;
  toastSupported: boolean;
}

interface Options {
  enabled: boolean;
  /** 与首屏列表共享水位线，避免首屏后再拉一份全量通知。 */
  watermarkRef?: MutableRefObject<number>;
  /** 每次轮询成功都回调（角标/计数/偏好状态）。 */
  onSnapshot: (_snapshot: NotificationPollSnapshot) => void;
  /** 首轮基线之后出现的新通知。 */
  onFresh: (items: NotificationItem[]) => void;
}

const POLL_INTERVAL_MS = 30_000;
const MAX_BACKOFF_MS = 120_000;

/** 首轮让出主线程：优先 idle，不支持时在首帧后执行。 */
function afterFirstPaint(afterIdle: () => void): () => void {
  const idleWindow = window as Window & { requestIdleCallback?: (_handler: () => void, options?: { timeout: number }) => number };
  if (idleWindow.requestIdleCallback) {
    const id = idleWindow.requestIdleCallback(() => afterIdle(), { timeout: 1000 });
    return () => idleWindow.cancelIdleCallback?.(id);
  }
  const id = window.requestAnimationFrame(() => afterIdle());
  return () => window.cancelAnimationFrame(id);
}

export function useNotificationPolling(options: Options): void {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (!options.enabled) return;
    let stopped = false;
    let timer = 0;
    let cancelInitial: (() => void) | undefined;
    let failures = 0;
    let baseline = !options.watermarkRef?.current;
    let inFlight = false;
    let watermark = options.watermarkRef?.current || 0;

    const schedule = (delay: number) => {
      if (!stopped) timer = window.setTimeout(() => void poll(), delay);
    };

    const poll = async () => {
      if (stopped || inFlight) return;
      if (document.hidden) {
        schedule(POLL_INTERVAL_MS);
        return;
      }
      inFlight = true;
      try {
        const { data } = await pollNotifications(watermark);
        if (stopped) return;
        watermark = Number(data.latest_id || watermark);
        if (latest.current.watermarkRef) latest.current.watermarkRef.current = watermark;
        latest.current.onSnapshot({
          unread: Number(data.unread || 0),
          counts: data.counts,
          toastEnabled: data.toast_enabled,
          toastSupported: typeof data.toast_enabled === 'boolean',
        });
        const fresh: NotificationItem[] = data.items || [];
        if (!baseline && fresh.length) latest.current.onFresh(fresh);
        baseline = false;
        failures = 0;
        schedule(POLL_INTERVAL_MS);
      } catch {
        failures = Math.min(failures + 1, 4);
        schedule(Math.min(POLL_INTERVAL_MS * 2 ** (failures - 1), MAX_BACKOFF_MS));
      } finally {
        inFlight = false;
      }
    };

    // 首屏列表已提供基线时不再立即发起全量 poll；独立使用时才延后到 idle/首帧。
    if (options.watermarkRef) schedule(POLL_INTERVAL_MS);
    else cancelInitial = afterFirstPaint(() => void poll());

    const onVisibilityChange = () => {
      if (document.hidden || inFlight) return;
      // 回到可见必须恢复轮询：首轮基线内的定时器已被清掉，若只在 !baseline 时 poll，
      // 共享 watermarkRef 的调用方会在首轮成功前切后台，导致此后永久停轮询。
      window.clearTimeout(timer);
      void poll();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      stopped = true;
      cancelInitial?.();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [options.enabled, options.watermarkRef]);
}
