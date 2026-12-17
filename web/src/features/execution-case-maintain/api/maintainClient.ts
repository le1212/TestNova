/**
 * 执行用例维护数据访问：用例最新内容、维护状态、AI 草稿、内容保存、撤销与建缺陷。
 * 组件只拿 data，错误文案仍由调用方用 errorText 处理。
 */
import { http } from '../../../shared/api/client';

export type AiTriage = 'change_case' | 'suspected_defect' | 'insufficient_input' | 'no_change';
export type AiField = 'title' | 'precondition' | 'steps' | 'expected';

export interface AiChange {
  field: AiField;
  label: string;
  old: string | string[];
  new: string | string[];
  reason?: string;
}

export interface AiResult {
  id: number | null;
  triage: AiTriage;
  changes: AiChange[];
  dropped: string[];
  notes: string[];
  placeholders: Array<{ field: AiField; label: string; samples: string[] }>;
  requirement: { point_id: number; point_title: string; document_name?: string; document_version?: string } | null;
  warnings: string[];
}

export interface CaseRow {
  id: number;
  title?: string | null;
  precondition?: string | null;
  steps?: string[] | null;
  expected?: string | null;
  updated_at?: string | null;
  requirement?: { point_id?: number; point_title?: string } | null;
}

export interface MaintainedPayload {
  title: string;
  precondition: string;
  steps: string[];
  expected: string;
  updated_at: string;
  snapshot_synced: boolean;
}

export interface UndonePayload {
  title: string;
  precondition: string;
  steps: string[];
  expected: string;
  updated_at: string;
  snapshot_restored: boolean;
}

export interface MaintenanceStatus {
  can_undo: boolean;
  last: {
    id: number;
    user_name: string;
    created_at: string;
    snapshot_synced: boolean;
    suggestion_id: number | null;
  } | null;
  conflict: string | null;
}

export interface MaintainDraftPayload {
  instruction: string;
  base: { title: string; precondition: string; steps: string[]; expected: string };
}

export interface SaveContentPayload {
  title: string;
  precondition: string;
  steps: string[];
  expected: string;
  sync_round_snapshot: boolean;
  expected_updated_at?: string;
  suggestion_id?: number;
}

export interface SaveContentResponse {
  updated_at?: string;
  snapshot_synced?: boolean;
}

export interface UndoMaintenanceResponse {
  restored?: Partial<CaseRow> | null;
  updated_at?: string;
  snapshot_restored?: boolean;
}

export interface DefectDraftPayload {
  title: string;
  description: string;
  severity: string;
  priority: string;
  record_id: number | null;
  instruction: string;
  ai_notes: string[];
}

export interface CreatedDefect {
  id: number;
  defect_no: string;
  title: string;
}

/** 用例库最新内容（与轮次快照可能不同），失败静默由调用方决定回退。 */
export async function fetchCaseDetail(caseId: number) {
  const { data } = await http.get<CaseRow>(`/cases/${caseId}`, { suppressErrorToast: true });
  return data;
}

/** 当前执行记录是否可撤销及其上次维护摘要；失败静默。 */
export async function fetchMaintenanceStatus(roundId: number, caseId: number) {
  const { data } = await http.get<MaintenanceStatus>(
    `/execution/rounds/${roundId}/cases/${caseId}/maintenance-status`,
    { suppressErrorToast: true }
  );
  return data;
}

/** 单条用例的 AI 维护建议：以当前表单内容为基准。 */
export async function generateMaintainDraft(roundId: number, caseId: number, payload: MaintainDraftPayload) {
  const { data } = await http.post<AiResult>(`/execution/rounds/${roundId}/cases/${caseId}/ai-maintain-draft`, payload);
  return data;
}

/** 保存维护后的用例内容，并按 sync_round_snapshot 决定是否同步本轮快照。 */
export async function saveCaseContent(roundId: number, caseId: number, payload: SaveContentPayload) {
  const { data } = await http.put<SaveContentResponse>(`/execution/rounds/${roundId}/cases/${caseId}/content`, payload);
  return data;
}

/** 撤销本用例上次维护（含快照恢复信息）。 */
export async function undoMaintenance(roundId: number, caseId: number) {
  const { data } = await http.post<UndoMaintenanceResponse>(`/execution/rounds/${roundId}/cases/${caseId}/undo-maintenance`);
  return data;
}

/** 从执行记录一键创建疑似缺陷。 */
export async function createCaseDefect(roundId: number, caseId: number, payload: DefectDraftPayload) {
  const { data } = await http.post<CreatedDefect>(`/execution/rounds/${roundId}/cases/${caseId}/defect`, payload);
  return data;
}
