/** 缺陷质量分析数据访问：分析聚合、发布门禁与版本筛选选项。 */
import { http } from '../../../shared/api/client';

export async function fetchDefectAnalytics(params: Record<string, unknown>) {
  const { data } = await http.get('/defects/analytics', { params });
  return data;
}

export async function fetchQualityGate(projectId: number) {
  const { data } = await http.get('/defects/quality-gate', { params: { project_id: projectId } });
  return data;
}

export async function fetchProjectVersions(projectId: number) {
  const { data } = await http.get('/versions', { params: { project_id: projectId } });
  return data;
}
