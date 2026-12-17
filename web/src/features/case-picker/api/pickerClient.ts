/** 用例挑选数据访问：用例候选列表、项目模块与适用端、批量加入版本用例集。 */
import { http } from '../../../shared/api/client';
import { listProjectDimensions, listProjectModules } from '../../../entities/project';

export async function fetchCasePickerList(projectId: number) {
  const { data } = await http.get('/cases', { params: { project_id: projectId, page_size: 100000 } });
  return data;
}

/** 转发实体公共 API：模块树只保留一处请求定义。 */
export async function fetchProjectModules(projectId: number) {
  return (await listProjectModules(projectId)).data;
}

/** 转发实体公共 API：适用端列表只保留一处请求定义。 */
export async function fetchProjectDimensions(projectId: number) {
  return (await listProjectDimensions(projectId)).data;
}

export async function addCasesToVersion(versionId: number, caseIds: number[]) {
  const { data } = await http.post(
    `/versions/${versionId}/cases`,
    { case_ids: caseIds },
    { suppressErrorToast: true },
  );
  return data;
}
