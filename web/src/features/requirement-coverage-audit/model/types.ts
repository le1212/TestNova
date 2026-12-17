/** 覆盖对账结果与联建议的数据形状（UI 与 api 段共用，避免 api→ui 反向依赖）。 */
export interface CoverageAuditSegment {
  no: number;
  text: string;
  status: 'covered' | 'gap' | 'review' | 'non_testable';
  requirement_point_ids: number[];
  requirement_point_titles: string[];
  point_ids: number[];
  point_titles: string[];
  evidence: 'excerpt' | 'point' | 'disposition' | 'none';
  test_point_count: number;
  case_count: number;
  reason: string;
  disposition: 'ignored' | 'linked' | null;
}

export interface CoveragePointGap {
  requirement_point_id: number;
  title: string;
  priority: string;
  test_point_count: number;
  case_count: number;
  reason: string;
}

export interface CoverageCaseGap {
  test_point_id: number;
  title: string;
  requirement_point_id: number;
  requirement_point_title: string;
  point_case_count: number;
}

export interface CoverageAuditSummary {
  total_segments: number;
  covered: number;
  gaps: number;
  review: number;
  non_testable: number;
  matched_by_evidence: number;
  matched_by_point: number;
  requirement_points_total: number;
  requirement_points_without_test_points: number;
  requirement_points_without_cases: number;
  test_points_total: number;
  test_points_with_cases: number;
  test_points_without_cases: number;
  case_gaps_truncated: boolean;
  segments_truncated: boolean;
  unmatched_truncated: boolean;
  algorithm_version: number;
}

export interface CoverageAuditResult {
  requirement_id: number;
  requirement_name: string;
  test_point_count: number;
  summary: CoverageAuditSummary;
  segments: CoverageAuditSegment[];
  point_gaps: CoveragePointGap[];
  case_gaps: CoverageCaseGap[];
  cached: boolean;
}

export interface CoverageGovernorSummary {
  total_points: number;
  /** 点级覆盖：有点级专项用例（E2E 不计入） */
  covered_points: number;
  uncovered_points: number;
  coverage_rate: number;
  /** 链路覆盖：被已有 E2E 场景经过的点数（不等于点级覆盖） */
  link_covered_points: number;
  unlinked_cases: number;
}

export interface CoverageLinkSuggestion {
  case_id: number;
  external_id: string | null;
  title: string;
  module_name: string | null;
  point_id: number;
  point_title: string;
  requirement_name: string;
  similarity: number;
}

export interface CoverageGeneratedPayload {
  points: Array<{ id: number; title: string }>;
  cases: any[];
}

export interface CaseLinkSuggestion {
  test_point_id: number;
  test_point_title: string;
  requirement_point_id: number;
  requirement_point_title: string;
  case_id: number;
  case_title: string;
  similarity: number;
}
