import type { Migration } from './types.js';

const TRACKED_FIELDS = [
  'title', 'description', 'severity', 'priority', 'status', 'defect_type', 'environment',
  'assignee_user_id', 'verifier_user_id', 'resolution', 'resolution_type',
  'found_in_version_id', 'fixed_in_version_id', 'target_fix_date', 'duplicate_of_defect_id',
  'labels', 'snapshot',
];
const CHANGE_ACTIONS = new Set(['updated', 'status_changed', 'batch_updated', 'ai_applied']);

function parseJson(value: unknown): Record<string, unknown> | null {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function eventValue(field: string, value: unknown): unknown {
  if ((field === 'labels' || field === 'snapshot') && typeof value === 'string') {
    try { return JSON.parse(value); } catch { return value; }
  }
  return value ?? null;
}

export const normalizeDefectEventChanges: Migration = {
  version: 18,
  name: '规范化缺陷字段变更记录',
  up(db) {
    const rows = db.prepare(`SELECT id, action, before_json, after_json FROM defect_events`).all() as any[];
    const update = db.prepare(`UPDATE defect_events SET before_json = ?, after_json = ? WHERE id = ?`);
    for (const row of rows) {
      if (!CHANGE_ACTIONS.has(row.action)) continue;
      const before = parseJson(row.before_json);
      const afterPayload = parseJson(row.after_json);
      const after = afterPayload?.values && typeof afterPayload.values === 'object' ? afterPayload.values as Record<string, unknown> : afterPayload;
      const fields = row.action === 'batch_updated' && Array.isArray(afterPayload?.fields) ? afterPayload.fields : TRACKED_FIELDS;
      if (!before || !after) continue;
      const changedBefore: Record<string, unknown> = {};
      const changedAfter: Record<string, unknown> = {};
      for (const field of fields) {
        if (!TRACKED_FIELDS.includes(field)) continue;
        const previous = eventValue(field, before[field]);
        const next = eventValue(field, after[field]);
        if (JSON.stringify(previous) === JSON.stringify(next)) continue;
        changedBefore[field] = previous;
        changedAfter[field] = next;
      }
      update.run(JSON.stringify(changedBefore), JSON.stringify(changedAfter), row.id);
    }
  },
};
