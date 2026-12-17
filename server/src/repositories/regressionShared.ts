/** 回归仓储共用的 SQL 拼装工具。 */
export function placeholders(count: number): string {
  return new Array(count).fill('?').join(',');
}

export function uniquePositiveIds(values: readonly number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const value of values) {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
