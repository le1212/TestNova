/** 用例详情数据访问：详情/相邻用例/自动化场景/AI 改进稿/删除。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';
import { listCaseAutomationScenarios } from '../../../entities/automation';

export async function fetchCaseDetail(id: number | string) {
  const { data } = await http.get(`/cases/${id}`);
  return data;
}

export async function fetchAdjacentCaseId(id: number | string, params: Record<string, unknown>) {
  const { data } = await http.get('/cases/ids', { params });
  return data;
}

export async function fetchCaseAutomationScenarios(caseId: number | string) {
  const { data } = await listCaseAutomationScenarios(Number(caseId));
  return data;
}

export async function runExecutionImproveDraft(caseId: number, recordId: number) {
  return http.post<{ data: unknown }>('/ai/capabilities/execution-improve-draft/run', {
    input: { case_id: caseId, record_id: recordId },
  }, { timeout: LONG_TIMEOUT_MS });
}

export async function deleteCaseRecord(id: number) {
  const { data } = await http.delete(`/cases/${id}`);
  return data;
}
