/** 用例仓储行类型与写入输入。 */
export interface CaseRow {
  [key: string]: unknown;
}

export interface CaseProjectRow {
  id: number;
  project_id: number;
}

export interface IdRow {
  id: number;
}

export interface CaseTagRow {
  tags: string | null;
}

export interface CaseAuthorRow {
  author: string | null;
}

export interface CaseAuthorBriefRow {
  id: number;
  username: string;
  display_name: string;
}

export interface FilterViewRow {
  id: number;
  project_id: number;
  owner_user_id: number | null;
  name: string;
  filters: string;
  scope: string;
  created_by: string | null;
  created_at: string;
}

export interface CaseInsertInput {
  external_id: string | null;
  project_id: number;
  module_id: number | null;
  requirement_point_id: number | null;
  endpoint_id: number | null;
  business_domain_id: number | null;
  title: string;
  priority: string;
  type: string | null;
  tags: string;
  precondition: string;
  steps: string;
  expected: string;
  author: string;
  author_user_id: number | null;
  status: string;
  custom: string;
}

export interface TransferCaseRow extends CaseRow {
  id: number;
  project_id: number;
  title: string;
  priority: string;
  type: string | null;
  tags: string;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
  author: string | null;
  status: string;
  custom: string;
}

export interface CaseEndpointKeyRow {
  k: string;
}

export interface CaseCommentRow {
  id: number;
  user_id: number | null;
  user_name: string;
  content: string;
  created_at: string;
}

export interface CaseActionRow {
  id: number;
  user_id: number | null;
  user_name: string;
  action: string;
  summary: string;
  changes: string;
  created_at: string;
}

export interface DuplicateTitleGroupRow {
  title: string;
  n: number;
}

export interface DuplicateCaseRow {
  id: number;
  external_id: string | null;
  title: string;
  priority: string;
  created_at: string;
  updated_at: string;
  module_name: string | null;
  module1_name: string | null;
  module2_name: string | null;
  module3_name: string | null;
}

export interface CaseContentRow {
  id: number;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
}

export interface CaseDetailRow extends CaseRow {
  id: number;
  project_id: number;
  title: string;
  tags: string | null;
  steps: string | null;
  custom: string | null;
  requirement_point_id: number | null;
  scenario_name: string | null;
  module1_name: string | null;
  module2_name: string | null;
  module3_name: string | null;
}

export interface CaseEndpointRow {
  id: number;
  endpoint_key: string;
  name: string;
}

export interface RequirementPointDetailRow {
  id: number;
  requirement_id: number;
  title: string;
  priority: string | null;
  description: string | null;
  requirement_name: string;
  requirement_version: string | null;
  requirement_description: string | null;
  requirement_raw_content: string | null;
}

export interface CaseHistoryRow {
  id: number;
  snapshot: string | null;
  attachments: string | null;
  [key: string]: unknown;
}

export interface CaseSuggestionRow {
  id: number;
  output_json: string;
}

export interface CaseImprovementInput {
  precondition: string;
  steps: string;
  expected: string;
  updatedAt: string;
}


