/**
 * 项目/版本/轮次的共享行类型：projects 与 projectOverview 共用，
 * 下沉到叶子避免 projectOverview → projects 的 type-only 反向依赖成环。
 */
export interface VersionSummaryRow {
  id: number;
  project_id: number;
  name: string;
  code: string | null;
  owner: string | null;
  description: string | null;
  plan_start: string | null;
  plan_end: string | null;
  status: string;
  created_by_user_id: number | null;
  created_at: string;
  [key: string]: unknown;
}

export interface LatestVersionRow extends VersionSummaryRow {
  case_count: number;
  latest_round_id?: number | null;
  latest_round_name?: string | null;
}

export interface RoundRow {
  id: number;
  version_id: number;
  name: string;
  status: string;
  created_by: string | null;
  created_at: string;
  scope_endpoints?: string;
  [key: string]: unknown;
}
