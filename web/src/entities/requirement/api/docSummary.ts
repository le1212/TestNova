/** 需求文档理解摘要：读取缓存与手动生成（生成计时费）。 */
import { http } from '../../../shared/api/client';

export function readDocSummary(requirementId: number) {
  return http.get(`/requirements/${requirementId}/doc-summary`);
}

export function generateDocSummary(requirementId: number) {
  return http.post(`/requirements/${requirementId}/doc-summary`);
}
