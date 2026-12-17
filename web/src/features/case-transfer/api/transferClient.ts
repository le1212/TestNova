/** 用例跨项目复制/移动数据访问。 */
import { http } from '../../../shared/api/client';
import { listProjectModules } from '../../../entities/project';

export interface TransferCasesPayload {
  case_ids: number[];
  target_project_id: number;
  target_module_id: number | null;
  mode: 'copy' | 'move';
}

/** 转发实体公共 API：目标项目模块树只保留一处请求定义。 */
export async function fetchProjectModules(projectId: number) {
  return (await listProjectModules(projectId)).data;
}

export async function transferCases(payload: TransferCasesPayload) {
  const { data } = await http.post('/cases/transfer', payload);
  return data;
}
