/** 缺陷创建数据访问：模块树、执行记录带入、重复检查、模板与提交。 */
import { http } from '../../../shared/api/client';
import { listProjectModules } from '../../../entities/project';

/** 转发实体公共 API：模块树只保留一处请求定义。 */
export async function fetchProjectModules(projectId: number) {
  return (await listProjectModules(projectId)).data;
}

export async function fetchDefectDraftFromExecution(executionId: number | string) {
  const { data } = await http.get(`/defects/from-execution/${executionId}`);
  return data;
}

export async function findDuplicateDefects(projectId: number, keyword: string) {
  const { data } = await http.get('/defects/duplicates', { params: { project_id: projectId, keyword } });
  return data;
}

export async function saveDefectTemplate(projectId: number, payload: Record<string, unknown>) {
  const { data } = await http.post('/defects/templates', { project_id: projectId, ...payload });
  return data;
}

export async function deleteDefectTemplate(id: number) {
  const { data } = await http.delete(`/defects/templates/${id}`);
  return data;
}

export async function ensureModulePath(projectId: number, names: string[]) {
  const { data } = await http.post(`/projects/${projectId}/modules/ensure-path`, { names });
  return data;
}

export async function submitDefect(payload: Record<string, unknown>) {
  const { data } = await http.post('/defects', payload);
  return data;
}
