/** 执行轮次数据访问：创建、计划更新、关闭与准出摘要。 */
import type { AxiosRequestConfig } from 'axios';
import { http } from '../../../shared/api/client';

type RoundId = number | string;

export function createExecutionRound(payload: any, config?: AxiosRequestConfig) {
  return http.post('/execution/rounds', payload, config);
}

export function updateExecutionRound(roundId: RoundId, payload: any) {
  return http.patch(`/execution/rounds/${roundId}`, payload);
}

export function getExecutionRoundSummary(roundId: RoundId) {
  return http.get(`/execution/rounds/${roundId}/summary`);
}
