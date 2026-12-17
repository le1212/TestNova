/** 优先级单一事实源：顺序与色板（原 store.ts 的 PRIORITY_MAP 与各页面内联顺序）。 */

export const PRIORITY_ORDER = ['P0', 'P1', 'P2', 'P3'] as const;

export const PRIORITY_COLOR: Record<string, string> = {
  P0: '#c0392b',
  P1: '#d98e32',
  P2: '#2f4a7d',
  P3: '#8a8f98',
};

/** 兼容别名：存量调用方以 PRIORITY_MAP 命名读取色板。 */
export const PRIORITY_MAP = PRIORITY_COLOR;
