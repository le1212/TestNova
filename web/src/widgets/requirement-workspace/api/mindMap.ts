/** 需求思维导图：读取导图数据与按需触发需求点 AI 分析。 */
import { http } from '../../../shared/api/client';

export function readRequirementMindMap(requirementId: number) {
  return http.get(`/requirements/${requirementId}/mindmap`);
}

export function analyzeMindMapPoint(requirementId: number, pointId: number, force: boolean) {
  return http.post(`/requirements/${requirementId}/points/${pointId}/ai-analysis`, { force });
}
