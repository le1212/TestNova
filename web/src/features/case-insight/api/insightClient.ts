/** 用例 AI 分析数据访问：读取缓存结果与按需生成，返回 axios response。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';

/** 读取已持久化的分析结果，没有结果时由服务端返回 exists=false。 */
export async function readCaseInsight(caseId: number) {
  return http.post('/ai/capabilities/case-insight/read', {
    input: { case_id: caseId },
  }, { timeout: LONG_TIMEOUT_MS });
}

/** 触发分析；force=true 时忽略缓存重新生成。 */
export async function runCaseInsight(caseId: number, force = false) {
  return http.post('/ai/capabilities/case-insight/run', {
    input: { case_id: caseId, force },
  }, { timeout: LONG_TIMEOUT_MS });
}
