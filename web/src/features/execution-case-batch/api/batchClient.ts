/** AI 批量维护数据访问：逐条生成维护草稿、按用例保存内容。 */
import { http } from '../../../shared/api/client';
import type { AiResult } from '../../execution-case-maintain';

export interface BatchSaveContentPayload {
  title: string;
  precondition: string;
  steps: string[];
  expected: string;
  sync_round_snapshot: boolean;
  expected_updated_at?: string;
  suggestion_id?: number;
}

export interface BatchSaveContentResponse {
  updated_at?: string;
  snapshot_synced?: boolean;
}

/** 批量维护按用例生成建议：只传说明，基准内容由服务端当前用例决定。 */
export async function generateBatchMaintainDraft(roundId: number, caseId: number, instruction: string) {
  const { data } = await http.post<AiResult>(
    `/execution/rounds/${roundId}/cases/${caseId}/ai-maintain-draft`,
    { instruction }
  );
  return data;
}

/** 保存单条批量维护结果：本轮未执行则同步快照，已执行只更新用例库。 */
export async function saveBatchCaseContent(roundId: number, caseId: number, payload: BatchSaveContentPayload) {
  const { data } = await http.put<BatchSaveContentResponse>(`/execution/rounds/${roundId}/cases/${caseId}/content`, payload);
  return data;
}
