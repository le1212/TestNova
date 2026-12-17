/** 缺陷仓储 SQL 拼装 helper：占位符/字面量/IN 子句/排序/编号更新语句。 */
export function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

/** 仅用于内部常量状态列表拼入 ORDER BY；值来自服务端常量，单引号转义保证安全。 */
export function sqlLiterals(values: readonly string[]): string {
  return values.map((value) => `'${String(value).replace(/'/g, "''")}'`).join(',');
}

export function inClause(column: string, values: readonly string[]): string {
  return `${column} IN (${placeholders(values)})`;
}

/** 编号更新语句：建单与导入同步共用。 */
export const UPDATE_DEFECT_NUMBER_SQL = `UPDATE defects SET defect_no = ? WHERE id = ?`;

/** 列表排序：按更新时间/计划日期/优先级/默认（开放状态优先）。 */
export function defectOrder(sortBy: string, sortOrder: 'ASC' | 'DESC', openStatuses: string[]): string {
  if (sortBy === 'updated' || sortBy === 'updated_at') return `d.updated_at ${sortOrder}`;
  if (sortBy === 'target_date' || sortBy === 'target_fix_date') {
    return `d.target_fix_date IS NULL, d.target_fix_date ${sortOrder}, d.id DESC`;
  }
  if (sortBy === 'priority') {
    return `CASE d.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END ${sortOrder}, d.id DESC`;
  }
  const open = sqlLiterals(openStatuses);
  return `CASE WHEN d.status IN (${open}) THEN 0 ELSE 1 END,
    CASE d.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,
    CASE WHEN d.target_fix_date IS NOT NULL AND date(d.target_fix_date) < date('now','localtime') THEN 0
      WHEN d.target_fix_date IS NOT NULL AND date(d.target_fix_date) <= date('now','localtime','+3 day') THEN 1 ELSE 2 END,
    d.target_fix_date IS NULL, d.target_fix_date ASC, d.id DESC`;
}
