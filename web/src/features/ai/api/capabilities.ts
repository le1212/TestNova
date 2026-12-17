/** AI 能力运行入口（失败分流等页面内联动作）。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';

export function runFailureTriage<T>(payload: Record<string, unknown>) {
  return http.post<{ data: T }>('/ai/capabilities/failure-triage/run', payload, { timeout: LONG_TIMEOUT_MS });
}
