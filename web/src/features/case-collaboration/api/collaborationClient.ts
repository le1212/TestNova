/** 用例留言与动态数据访问。 */
import { http } from '../../../shared/api/client';

export function fetchCaseComments(caseId: number) {
  return http.get(`/cases/${caseId}/comments`);
}

export function fetchCaseActions(caseId: number) {
  return http.get(`/cases/${caseId}/actions`);
}

export function addCaseComment(caseId: number, content: string) {
  return http.post(`/cases/${caseId}/comments`, { content });
}
