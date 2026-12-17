/** 覆盖治理抽屉数据访问：总览、归属建议、零覆盖点补齐与落库。 */
import { http, LONG_TIMEOUT_MS } from '../../../shared/api/client';
import type {
  CoverageGeneratedPayload,
  CoverageGovernorSummary,
  CoverageLinkSuggestion,
} from '../model/types';

export function readCoverageSummary(projectId: number) {
  return http.get<CoverageGovernorSummary>('/coverage/summary', { params: { project_id: projectId } });
}

export function previewCoverageLinks(projectId: number) {
  return http.get<{ suggestions: CoverageLinkSuggestion[]; elapsed_ms: number }>('/coverage/link-preview', {
    params: { project_id: projectId, limit: 300, min_similarity: 0.45 },
  });
}

export function applyCoverageLinks(projectId: number, links: Array<{ case_id: number; point_id: number }>) {
  return http.post<{ updated: number; skipped?: number }>('/coverage/apply-links', { project_id: projectId, links });
}

export function readUncoveredPoints(projectId: number) {
  return http.get<{ rows: Array<{ point_id: number }> }>('/coverage/uncovered-points', {
    params: { project_id: projectId, limit: 30 },
  });
}

export function generateCoverageCases(projectId: number, pointIds: number[]) {
  return http.post<CoverageGeneratedPayload>(
    '/coverage/generate-for-points',
    { project_id: projectId, point_ids: pointIds },
    { timeout: LONG_TIMEOUT_MS },
  );
}

export function importGeneratedCoverageCases(projectId: number, cases: unknown[]) {
  return http.post<{ inserted: number }>('/cases/import-ai', { project_id: projectId, cases });
}
