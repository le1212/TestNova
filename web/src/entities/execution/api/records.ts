/** 执行记录数据访问：分页查询与全量导出。 */
import { http } from '../../../shared/api/client';

export function listExecutionRecords(params: Record<string, unknown>) {
  return http.get('/execution/records', { params });
}

export function exportExecutionRecords(params: Record<string, unknown>) {
  return http.get('/execution/records/export', { params, timeout: 300_000 });
}
