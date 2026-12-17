/** 决策检查读取/运行（测试点可测性、需求点质量等共用）。 */
import { http } from '../../../shared/api/client';

export function getDecisionCheck<T>(endpoint: string) {
  return http.get<T>(endpoint);
}

export function runDecisionCheck<T>(endpoint: string) {
  return http.post<{ findings?: T[] }>(endpoint);
}
