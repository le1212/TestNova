/** 组织管理共享类型。 */
export interface OrgRow {
  id: number;
  name: string;
  code: string | null;
  description: string;
  project_count: number;
  member_count: number;
  created_at: string;
}

export interface OrgMember {
  user_id: number;
  username: string;
  display_name: string;
  status: string;
  role_names: string | null;
  role_codes: string | null;
}

export interface AssignableUser {
  id: number;
  username: string;
  display_name: string;
  status: string;
}

export interface OrgRole {
  id: number;
  name: string;
  code: string;
  description: string;
}
