/** 需求文档导入质量体检（第 0 层确定性 lint）。 */
import { http } from '../../../shared/api/client';
import type { AuditReport } from '../model/types';

export function readRequirementAudit(docId: number) {
  return http.get<{ report: AuditReport; checked_at?: string }>(`/requirements/${docId}/audit`);
}
