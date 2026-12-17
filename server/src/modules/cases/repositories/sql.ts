/** 用例仓储 SQL helper：IN 占位符。 */
export function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}
