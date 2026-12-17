/** 用例评审数据访问：详情、逐条结论、完成/取消。 */
import { http } from '../../../shared/api/client';

export async function fetchCaseReview(id: number | string) {
  const { data } = await http.get(`/case-reviews/${id}`);
  return data;
}

export async function concludeCaseReviewItem(id: number | string, caseId: number, payload: Record<string, unknown>) {
  const { data } = await http.post(`/case-reviews/${id}/items/${caseId}/conclusion`, payload);
  return data;
}

export async function finishCaseReview(id: number | string) {
  const { data } = await http.put(`/case-reviews/${id}/finish`);
  return data;
}

export async function cancelCaseReview(id: number | string) {
  const { data } = await http.put(`/case-reviews/${id}/cancel`);
  return data;
}
