/** 缺陷 AI 能力数据访问：总结读取/生成与质量检查（质量检查由 features/ai 的 useDecisionCheck 统一承担）。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';

export async function readDefectSummary(defectId: number) {
  const { data } = await http.post('/ai/capabilities/defect-summary/read', { input: { defect_id: defectId } });
  return (data as { data?: unknown }).data;
}

export async function runDefectSummary(defectId: number) {
  const response = await http.post('/ai/capabilities/defect-summary/run', {
    input: { defect_id: defectId },
  }, { timeout: LONG_TIMEOUT_MS });
  return (response.data as { data?: unknown }).data;
}
