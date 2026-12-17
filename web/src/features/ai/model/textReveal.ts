/**
 * 打字机式增量揭示：SSE 文本先入缓冲，再按节奏分批写给消息列表。
 * 从 workbenchChat 抽出，保持「完整响应约一秒内显示、正常增量保持实时感」的原节奏。
 */
export interface TextReveal {
  push: (delta: string) => void;
  wait: () => Promise<void>;
  clear: () => void;
}

export function createTextReveal(onDelta: (delta: string) => void): TextReveal {
  let pendingText = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settled: (() => void) | null = null;

  function clear() {
    pendingText = '';
    if (timer) clearTimeout(timer);
    timer = null;
    settled?.();
    settled = null;
  }

  function wait() {
    return new Promise<void>((resolve) => {
      if (!pendingText && !timer) resolve();
      else settled = resolve;
    });
  }

  function reveal() {
    timer = null;
    if (!pendingText) {
      settled?.();
      settled = null;
      return;
    }
    const batchSize = Math.max(12, Math.min(120, Math.ceil(pendingText.length / 45)));
    const delta = pendingText.slice(0, batchSize);
    pendingText = pendingText.slice(batchSize);
    onDelta(delta);
    if (pendingText) timer = setTimeout(reveal, 18);
    else {
      settled?.();
      settled = null;
    }
  }

  function push(delta: string) {
    if (!delta) return;
    pendingText += delta;
    if (!timer) timer = setTimeout(reveal, 18);
  }

  return { push, wait, clear };
}
