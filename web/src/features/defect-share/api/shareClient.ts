/** 缺陷分享数据访问：列表、生成、撤销。 */
import { http } from '../../../shared/api/client';

export async function fetchDefectShares(defectId: number) {
  const { data } = await http.get(`/defects/${defectId}/shares`);
  return data;
}

export async function createDefectShare(defectId: number, payload: { password: string; expires_at: string | null }) {
  const { data } = await http.post(`/defects/${defectId}/share`, payload);
  return data;
}

export async function revokeDefectShare(shareId: number) {
  const { data } = await http.delete(`/defects/shares/${shareId}`);
  return data;
}
