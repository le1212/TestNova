/** 统计实体数据访问：版本执行统计、验收报告与计划报告。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';

export function readVersionStats(versionId: number | string) {
  return http.get(`/stats/version/${versionId}`);
}

export function generateVersionStatsReport(versionId: number | string, format: 'docx' | 'md' | 'html', payload?: any) {
  return http.post(
    `/stats/version/${versionId}/report?format=${format}`,
    payload,
    { timeout: LONG_TIMEOUT_MS },
  );
}

export function generateVersionPlanReport(versionId: number | string) {
  return http.get(`/stats/version/${versionId}/plan-report`);
}
