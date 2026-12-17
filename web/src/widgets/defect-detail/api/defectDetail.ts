/** 缺陷详情数据访问：详情/时效、关联对象、回归、编辑/流转与附件。 */
import { http } from '../../../shared/api/client';
import { transitionDefect as requestTransition } from '../../../entities/defect';

export async function fetchDefectDetail(id: number) {
  const { data } = await http.get(`/defects/${id}`);
  return data;
}

export async function fetchDefectSla(id: number) {
  const { data } = await http.get(`/defects/${id}/sla`);
  return data;
}

/** 队列相邻缺陷：导航按钮失败不打扰页面（静默，按钮保持禁用）。 */
export async function fetchDefectNeighbors(id: number) {
  const { data } = await http.get(`/defects/${id}/neighbors`, { suppressErrorToast: true });
  return data;
}

export async function fetchDefectCandidates(projectId: number) {
  const { data } = await http.get('/defects', { params: { project_id: projectId, page_size: 100 } });
  return data;
}

export async function fetchCaseDetail(caseId: number) {
  const { data } = await http.get(`/cases/${caseId}`);
  return data;
}

export async function fetchDefectRegressionRounds(id: number) {
  const { data } = await http.get(`/defects/${id}/regression/rounds`, { suppressErrorToast: true });
  return data;
}

export async function fetchDefectRegressionCases(id: number) {
  const { data } = await http.get(`/defects/${id}/regression/cases`);
  return data;
}

export async function createDefectRegression(id: number, caseIds: number[]) {
  const { data } = await http.post(`/defects/${id}/regression`, { case_ids: caseIds });
  return data;
}

export async function updateDefect(id: number, payload: Record<string, unknown>) {
  const { data } = await http.patch(`/defects/${id}`, payload);
  return data;
}

/** 转发实体公共 API：流转请求只保留一处定义（含静默错误选项）。 */
export async function transitionDefect(id: number, payload: Record<string, unknown>) {
  const { data } = await requestTransition(id, payload);
  return data;
}

export async function uploadDefectAttachment(id: number, file: File) {
  const form = new FormData();
  form.append('file', file);
  const { data } = await http.post(`/defects/${id}/attachments`, form);
  return data;
}

export async function deleteDefectAttachment(id: number, attachmentId: number) {
  const { data } = await http.delete(`/defects/${id}/attachments/${attachmentId}`);
  return data;
}
