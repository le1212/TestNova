/** 本地墙钟时间工具：数据库里存的是本地时间字符串（YYYY-MM-DD HH:mm:ss），跨库比较必须用同一口径。 */

/** 唯一的墙钟格式化实现：sv-SE 输出 YYYY-MM-DD HH:mm:ss 本地时间。 */
function formatWallClock(date: Date): string {
  return date.toLocaleString('sv-SE').replace('T', ' ');
}

export function wallClockNow(offsetMs = 0): string {
  return formatWallClock(new Date(Date.now() + offsetMs));
}

/**
 * 把外部传入的时间（典型是前端 `new Date().toISOString()`）规范成本地墙钟字符串。
 * MySQL 的 DATETIME 列不接受带 T/Z 的 ISO 8601（严格模式直接报错），写库前必须转换；
 * 空值或无法解析时回退当前时间，保证写入不会因时间格式失败。
 */
export function toWallClock(value: unknown, fallback: string = wallClockNow()): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return fallback;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return fallback;
  return formatWallClock(date);
}

const UNIT_MS: Record<string, number> = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
};

/**
 * SQLite 时间修饰符（如 '-30 minutes'、'-7 days'）转绝对墙钟时间。
 * 3 参数 datetime('now','localtime', ?) 在 MySQL 无等价函数，调用点改为直接绑定本函数的返回值。
 */
export function cutoffFromSqliteModifier(modifier: string): string {
  const match = /^\s*([+-]?\d+)\s+(second|minute|hour|day)s?\s*$/i.exec(String(modifier));
  if (!match) throw new Error(`不支持的时间修饰符: ${modifier}`);
  return wallClockNow(Number(match[1]) * UNIT_MS[match[2].toLowerCase()]);
}
