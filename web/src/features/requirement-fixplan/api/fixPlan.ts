/** 需求点纠偏/质量修复计划：体检读取、计划构建与分批应用。 */
import { http } from '../../../shared/api/client';
import type { ApplyPlanResult, FixPlan, QualityFixPlanResponse } from '../../../entities/requirement';

export function buildRequirementFixPlan(docId: number, mode: 'align' | 'quality', force: boolean) {
  const endpoint = mode === 'quality' ? `/requirements/${docId}/quality-fix-plan` : `/requirements/${docId}/fix-plan`;
  return http.post<QualityFixPlanResponse & { audit?: { issue_count: number; score: number }; plan: FixPlan }>(
    endpoint,
    { force },
    { timeout: 300000 },
  );
}

export function applyRequirementFixPlan(docId: number, ops: FixPlan['ops']) {
  return http.post<{ result: ApplyPlanResult; point_count: number }>(`/requirements/${docId}/apply-plan`, { ops });
}
