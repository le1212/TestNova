/** AI 配置与用量。 */
import { http } from '../../../shared/api/client';

export function getAiSettings() {
  return http.get('/settings/ai');
}

export function updateAiSettings(payload: Record<string, unknown>) {
  return http.put('/settings/ai', payload);
}

export function getAiUsage(days = 7) {
  return http.get('/settings/ai/usage', { params: { days } });
}
