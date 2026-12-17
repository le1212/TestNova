/** 用例 AI 改进稿数据访问：按检查结论起草改进稿，人工确认后写回用例。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';

/** 按指定检查结论起草改进稿，返回 axios response，调用方读取 response.data。 */
export async function runCaseImproveDraft(caseId: number, codes: unknown) {
  return http.post('/ai/capabilities/case-improve-draft/run', {
    input: { case_id: caseId, codes },
  }, { timeout: LONG_TIMEOUT_MS });
}

/** 把人工勾选的改进字段写回用例，返回 axios response，调用方读取 response.data。 */
export async function applyCaseImprovement(caseId: number, body: Record<string, unknown>) {
  return http.post<{ changes: unknown[] }>(`/cases/${caseId}/improve-apply`, body, { timeout: LONG_TIMEOUT_MS });
}
