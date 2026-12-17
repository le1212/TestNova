/** 用例执行入口数据访问：版本详情、执行轮次、版本列表与轮次创建。 */
import { http } from '../../../shared/api/client';
import { listVersions } from '../../../entities/version';

export async function fetchVersion(versionId: number) {
  const { data } = await http.get(`/versions/${versionId}`);
  return data;
}

export async function fetchExecutionRound(roundId: number) {
  const { data } = await http.get(`/execution/rounds/${roundId}`);
  return data;
}

/** 转发实体公共 API：版本列表只保留一处请求定义。 */
export async function fetchVersions(projectId: number) {
  return (await listVersions(projectId)).data;
}

export async function createExecutionRound(versionId: number) {
  const { data } = await http.post('/execution/rounds', { version_id: versionId });
  return data;
}
