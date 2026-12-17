/** 接口定义工作台的共享类型。 */
export interface ApiDefinition {
  id: number;
  project_id: number;
  name: string;
  method: string;
  path: string;
  folder: string;
  headers: string;
  body: string;
  body_type: string;
  response_definition: string;
  description: string;
  status: string;
  content_hash: string;
  updated_at: string;
}

/** 定义详情「用例」页签的行：GET /apitest/definitions/:id/cases 返回（headers/body 为原始 JSON 字符串）。 */
export interface DefinitionCaseRow {
  id: number;
  name: string;
  method: string;
  url: string;
  headers: string;
  body: string;
  body_type: string;
  folder: string;
  definition_id?: number | null;
  definition_hash?: string;
  updated_at: string;
  sync_state: 'synced' | 'stale' | 'unknown';
}

/** 全局 CASE 页签的行：GET /apitest/cases（parseCaseRow 已解析 headers/assertions）。 */
export interface WorkbenchCase {
  id: number;
  name: string;
  method: string;
  url: string;
  folder: string;
  headers: { key: string; value: string; enabled?: boolean }[];
  body: string;
  body_type: string;
  assertions: unknown[];
  scripts?: string;
  description?: string;
  updated_at: string;
}

/** 全局 CASE 页签的挂接信息：由各定义的 cases 端点聚合反查（含待同步判定）。 */
export interface CaseLinkInfo {
  definitionId: number;
  definitionName: string;
  sync_state: 'synced' | 'stale' | 'unknown';
}

export interface MockScenarioLite {
  id: number;
  name: string;
  token: string;
  enabled: number;
  rule_count: number;
}

export interface MockRuleRow {
  id: number;
  scenario_id: number;
  definition_id?: number | null;
  priority: number;
  name: string;
  response_status: number;
  enabled: number;
  hit_count: number;
}

/** MOCK 页签的平铺行：规则 + 所属场景上下文。 */
export interface MockRowView extends MockRuleRow {
  scenarioName: string;
  token: string;
}

export interface ReferenceCase {
  id: number;
  name: string;
  method: string;
  url: string;
  folder: string;
  updated_at: string;
}

export interface ReferenceScenario {
  id: number;
  name: string;
  updated_at: string;
}

export interface HistoryRow {
  id: number;
  case_id: number;
  case_name: string;
  status: number;
  result?: string;
  duration_ms: number;
  response_size: number;
  created_at: string;
}

export interface ImportResult {
  created: number;
  updated: number;
  skipped: number;
  unparsed?: number;
  total?: number;
}

export interface HeaderRow {
  key: string;
  value?: string;
  enabled?: boolean;
}

export interface Props {
  projectId?: number;
  /** 从 CASE 列表点「调试」：由 ApiTest 主壳切回调试视图并打开该用例。 */
  onOpenDebugCase: (_c: WorkbenchCase) => void;
  /** 通知深链：进入页面后自动打开该定义详情（如接口用例生成完成）。 */
  initialDefinitionId?: number | null;
}

/* ---------- 定义 ↔ 用例 同步确认（两列 diff 简表） ---------- */
