/** Read model for a defect and its related operational records. */
import * as defectsRepo from '../repositories/index.js';
import { dueState } from '../domain/workflow.js';

function parseJson(value: any, fallback: any = null): any {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}

function normalizeLabels(value: unknown): string[] {
  const items = Array.isArray(value) ? value : String(value || '').split(/[,，]/);
  return [...new Set(items.map((item) => String(item).trim()).filter(Boolean))].slice(0, 20);
}

export async function getDefectDetail(id: number): Promise<any | null> {
  const defect = await defectsRepo.findDefectDetailBase(id);
  if (!defect) return null;
  const [cases, executions, requirements, versions, comments, events, flow, suggestions, watchers, attachments] = await Promise.all([
    defectsRepo.listDefectDetailCases(id),
    defectsRepo.listDefectDetailExecutions(id),
    defectsRepo.listDefectDetailRequirements(id),
    defectsRepo.listDefectDetailVersions(id),
    defectsRepo.listDefectComments(id),
    defectsRepo.listDefectDetailEvents(id),
    defectsRepo.listDefectFlow(id),
    defectsRepo.listDefectAiSuggestions(id),
    defectsRepo.listDefectDetailWatchers(id),
    defectsRepo.listDefectDetailAttachments(id),
  ]);
  const activeNode = [...flow].reverse().find((row) => !row.completed_at && row.to_status === defect.status) || [...flow].reverse().find((row) => row.to_status === defect.status);
  return {
    ...defect,
    labels: normalizeLabels(parseJson(defect.labels, [])),
    due_state: dueState(defect.target_fix_date),
    snapshot: parseJson(defect.snapshot, {}),
    custom_fields: parseJson(defect.custom_fields, {}),
    attachments: attachments.map((row) => ({ ...row, uid: `att-${row.id}`, stored_name: row.storage_key, name: row.filename })),
    cases,
    executions: executions.map((row) => ({ ...row, snapshot: parseJson(row.snapshot, {}), attachments: parseJson(row.attachments, []) })),
    requirements,
    versions,
    watchers,
    comments: comments.map((row) => ({ ...row, attachments: parseJson(row.attachments, []) })),
    events: events.map((row) => ({ ...row, before: parseJson(row.before_json), after: parseJson(row.after_json) })),
    flow: flow.map((row) => ({ ...row, input: parseJson(row.input_json, {}), completion: parseJson(row.completion_json, {}) })),
    current_node: {
      status: defect.status,
      assignee_user_id: activeNode?.assigned_to_user_id ?? (['resolved', 'pending_verification'].includes(defect.status) ? defect.verifier_user_id : defect.assignee_user_id),
      assignee_name: activeNode?.assigned_to_name ?? (['resolved', 'pending_verification'].includes(defect.status) ? defect.verifier_name : defect.assignee_name),
    },
    ai_suggestions: suggestions.map((row) => ({ ...row, input_snapshot: parseJson(row.input_snapshot, {}), output: parseJson(row.output_json, {}) })),
  };
}
