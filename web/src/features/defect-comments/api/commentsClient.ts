/** 缺陷评论数据访问。 */
import { http } from '../../../shared/api/client';

export async function fetchDefectComments(defectId: number) {
  const { data } = await http.get(`/defects/${defectId}/comments`);
  return data;
}

export async function addDefectComment(defectId: number, payload: Record<string, unknown>) {
  const { data } = await http.post(`/defects/${defectId}/comments`, payload);
  return data;
}
