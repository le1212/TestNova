/**
 * 缺陷仓储行类型与过滤条件。
 */
export type DefectRow = Record<string, any>;

export interface DefectListFilters {
  projectId: number;
  deleted: boolean;
  defectId?: number;
  keyword?: string;
  statuses?: string[];
  severities?: string[];
  priorities?: string[];
  defectTypes?: string[];
  sources?: string[];
  resolutionTypes?: string[];
  reporterUserId?: number;
  verifierUserId?: number;
  versionId?: number;
  label?: string;
  createdFrom?: string;
  createdTo?: string;
  due?: string;
  view?: string;
  userId?: number;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  pageSize?: number;
  offset?: number;
}

export interface DefectAnalyticsFilters {
  projectId: number;
  dateFrom?: string | null;
  dateTo?: string | null;
  versionId?: number | null;
}

export interface DefectTransitionValues {
  id: number;
  title: string;
  description: string;
  severity: string;
  priority: string;
  status: string;
  defectType: string;
  environment: string | null;
  assigneeUserId: number | null;
  verifierUserId: number | null;
  resolution: string | null;
  resolutionType: string | null;
  foundInVersionId: number | null;
  fixedInVersionId: number | null;
  targetFixDate: string | null;
  duplicateOfDefectId: number | null;
  labels: string;
  snapshot: string;
  customFields: string;
  resolverUserId: number | null;
  resolvedAt: string | null;
  verificationNote: string | null;
  verifiedAt: string | null;
  firstResponseAt: string | null;
  inProgressAt: string | null;
  verificationCycle: number;
  reopenedAt: string | null;
  reopenReason: string | null;
  slaPausedSeconds: number;
  slaPausedAt: string | null;
  updatedAt: string;
}
