/** 执行工作台的数据访问：页面内的 http / upload 调用统一收口为具名函数。 */
import { http, upload, type UploadOptions } from '../../../shared/api/client';

export interface ExecutionDraftPayload {
  note: string;
  defect_url: string;
  actual_result: string;
  attachments: string[];
  defect_id: number | null;
}

export interface ExecutionRecordPayload {
  round_id: number;
  case_id: number;
  endpoint_id: number | null;
  result: string;
  note?: string;
  actual_result?: string;
  reason?: string;
  defect_url?: string;
  defect_id?: number;
  attachment_tokens?: string[];
  duration_ms?: number;
}

/** 轮次详情：response.data = { round, version, cases, records, states }。 */
export function getExecutionRound(roundId: string | number | undefined) {
  return http.get(`/execution/rounds/${roundId}`);
}

export function saveExecutionDraft(roundId: string | number | undefined, caseId: number, payload: ExecutionDraftPayload) {
  return http.put(`/execution/rounds/${roundId}/drafts/${caseId}`, payload);
}

/** 按用例取执行历史：旧服务端无此端点，失败时静默（由调用方保留本轮记录）。 */
export function getCaseHistory(caseId: number, endpointId: number) {
  return http.get(`/execution/cases/${caseId}/history`, {
    params: { endpoint_id: endpointId },
    suppressErrorToast: true,
  });
}

export function getExecutionDraft(roundId: string | number | undefined, caseId: number) {
  return http.get(`/execution/rounds/${roundId}/drafts/${caseId}`);
}

/** 刷新后草稿只存了缺陷 ID，反查一次补全展示标签。 */
export function getDefectById(projectId: number, defectId: number) {
  return http.get('/defects', { params: { project_id: projectId, defect_id: defectId, page_size: 1 } });
}

export function createExecutionRecord(payload: ExecutionRecordPayload) {
  return http.post('/execution/records', payload);
}

/** 指定端实例最近一条执行记录（旧服务端保存后只回 id，需要回查记录本体）。 */
export function getLatestExecutionRecord(roundId: string | number | undefined, caseId: number, endpointId: number) {
  return http.get(`/execution/rounds/${roundId}/records/${caseId}`, { params: { endpoint_id: endpointId } });
}

export function listBackfillDrafts(roundId: number) {
  return http.get('/execution/backfill-drafts', {
    params: { round_id: roundId, status: 'pending' },
    suppressErrorToast: true,
  });
}

export function applyBackfillDraft(draftId: number, expectedVersionNo?: number) {
  return http.post(`/execution/backfill-drafts/${draftId}/apply`, {
    expected_version_no: expectedVersionNo ?? undefined,
  });
}

export function rejectBackfillDraft(draftId: number) {
  return http.post(`/execution/backfill-drafts/${draftId}/reject`, {});
}

/** 批量应用/拒绝本轮全部待审核草稿：返回成功数与失败明细，不因单条失败整批回滚。 */
export function applyPendingBackfillDrafts(roundId: number) {
  return http.post('/execution/backfill-drafts/apply-pending', { round_id: roundId });
}

export function rejectPendingBackfillDrafts(roundId: number, reason = '') {
  return http.post('/execution/backfill-drafts/reject-pending', { round_id: roundId, reason });
}

export function deleteExecutionRecord(recordId: number) {
  return http.delete(`/execution/records/${recordId}`);
}

export function searchDefects(projectId: number, keyword: string, pageSize = 20) {
  return http.get('/defects', { params: { project_id: projectId, keyword, page_size: pageSize } });
}

/** 粘贴截图上传：upload 直接返回落库后的 data（stored_name / filename / temp_token）。 */
export function uploadExecutionAttachment(file: File, options?: UploadOptions) {
  return upload('/execution/attachments', file, undefined, options);
}
