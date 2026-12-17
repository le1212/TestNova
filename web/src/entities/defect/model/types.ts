/** 缺陷实体类型：接口行字段与表单值。 */

export type DefectStatus =
  | 'new'
  | 'pending_confirmation'
  | 'acknowledged'
  | 'in_progress'
  | 'deferred'
  | 'resolved'
  | 'pending_verification'
  | 'closed'
  | 'reopened';

export type DefectUser = { id: number; username?: string; display_name?: string };

export type DefectAttachment = {
  uid: string;
  name: string;
  stored_name?: string;
  size?: number;
  mime?: string;
  status?: 'done' | 'uploading' | 'error' | 'removed';
};

export type DefectMeta = {
  users: DefectUser[];
  versions: Array<{ id: number; name: string; code?: string }>;
  modules: Array<{ id: number; name: string; parent_id?: number | null }>;
  templates: Array<{
    id: number;
    name: string;
    defect_type?: string;
    fields?: Record<string, unknown>;
    custom_fields?: CustomFieldDefinition[];
  }>;
  resolution_types: string[];
  status_flow: Partial<Record<DefectStatus, DefectStatus[]>>;
};

/** 自定义字段定义（P1 对标 MS 字段设置）：key 与后端净化白名单一致。 */
export type CustomFieldDefinition = {
  key: string;
  label: string;
  type: 'text' | 'select' | 'multiselect' | 'number' | 'date';
  options?: string[];
  required?: boolean;
};

export type CustomFieldValue = string | number | boolean | string[];

export type DefectFormValues = {
  title: string;
  description: string;
  severity: string;
  priority: string;
  defect_type: string;
  assignee_user_id?: number;
  verifier_user_id?: number;
  found_in_version_id?: number;
  module_id?: number;
  target_fix_date?: string;
  labels?: string;
  environment?: string;
  precondition?: string;
  test_data?: string;
  steps: string;
  expected?: string;
  actual?: string;
  remark?: string;
  os?: string;
  browser?: string;
  device?: string;
  build_version?: string;
  root_cause?: string;
  fix_note?: string;
  verification_result?: string;
};
