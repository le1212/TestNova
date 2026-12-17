/** 禅道同步数据访问：连接配置、探测、双向同步。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';

export async function fetchZentaoConnection(projectId: number) {
  const { data } = await http.get('/defects/zentao/connection', {
    params: { project_id: projectId },
    suppressErrorToast: true,
  });
  return data;
}

export async function saveZentaoConnection(projectId: number, values: Record<string, unknown>) {
  const { data } = await http.post('/defects/zentao/connection', { project_id: projectId, ...values });
  return data;
}

export async function testZentaoConnection(projectId: number) {
  const { data } = await http.post('/defects/zentao/connection/test', { project_id: projectId });
  return data;
}

export async function syncZentao(direction: 'pull' | 'push', projectId: number) {
  // 禅道全量同步（拉取+推送外发），外部系统往返多轮，放宽默认 30s
  const { data } = await http.post(`/defects/zentao/sync/${direction}`, { project_id: projectId }, { timeout: LONG_TIMEOUT_MS });
  return data;
}
