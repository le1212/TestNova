/** 覆盖对账：AI 核对、人工处置与测试点-用例自动关联。 */
import { http } from '../../../shared/api/client';
import type { CaseLinkSuggestion, CoverageAuditResult } from '../model/types';

export function runCoverageAudit(requirementId: number, force: boolean) {
  return http.post<CoverageAuditResult & { cached: boolean }>(
    '/ai/coverage-reconciliation',
    { requirement_id: requirementId, force },
    { timeout: 300_000 },
  );
}

export function ignoreCoverageSegment(payload: {
  project_id: number;
  requirement_id: number;
  segment_no: number;
  segment_text: string;
  status: 'ignored';
  note: string;
}) {
  return http.post('/coverage/dispositions', payload);
}

export function previewCaseLinks(payload: {
  project_id: number;
  requirement_id: number;
  requirement_point_id: number;
}) {
  return http.post<{ suggestions: CaseLinkSuggestion[]; scanned_test_points: number }>(
    '/testpoints/link-cases/preview',
    payload,
  );
}

export function applyCaseLinks(payload: {
  project_id: number;
  requirement_id: number;
  suggestions: Array<{ test_point_id: number; case_id: number }>;
}) {
  return http.post<{ linked: number; invalid: Array<unknown> }>('/testpoints/link-cases/apply', payload);
}
