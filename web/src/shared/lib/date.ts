import dayjs from 'dayjs';

/**
 * 日期展示格式化唯一入口。
 * 只用于展示/导出文案；日期选择器初值、比较与计算仍直接用 dayjs。
 * 空值或非法日期返回 fallback，避免界面出现 Invalid Date。
 */
export function formatDate(value: unknown, pattern = 'YYYY-MM-DD', fallback = '—'): string {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = dayjs(value as dayjs.ConfigType);
  return parsed.isValid() ? parsed.format(pattern) : fallback;
}
