export type RequirementPriority = 'P0' | 'P1' | 'P2' | 'P3';
export type RequirementPointStatus = 'open' | 'clarifying' | 'confirmed';

export interface RequirementDocument {
  id: number;
  project_id: number;
  name: string;
  version?: string;
  description?: string;
  source_file?: string;
  raw_content?: string;
  point_count?: number;
  /** 文档级端归属（需求点生效端的第一兜底来源） */
  endpoint_id?: number | null;
  endpoint_name?: string | null;
  /** 有点级专项用例的需求点数（不含 E2E 的覆盖口径） */
  covered_count?: number;
  /** 被已有 E2E 场景经过的需求点数（链路覆盖，不等于点级覆盖） */
  link_covered_count?: number;
  case_count?: number;
  /** 原文批注条数：用于提示「修改原文」会造成哪些既有引用偏移 */
  annotation_count?: number;
  updated_at?: string;
}

/** 删除需求文档的影响预检：用例不随文档删除，只解除来源需求点关联 */
export interface RequirementDeleteImpact {
  point_count: number;
  test_point_count: number;
  case_count: number;
}

export interface RequirementDeleteResult extends RequirementDeleteImpact {
  /** 本次实际软删除的用例数；未勾选「同时删除」时为 0 */
  deleted_cases: number;
}

export interface RequirementPoint {
  id: number;
  requirement_id: number;
  title: string;
  description: string;
  priority: RequirementPriority;
  category: string;
  /** PRD 侧编号（REQ-xx / TP-xxx），用例导入受控匹配的锚点 */
  code?: string | null;
  endpoint_id?: number | null;
  business_domain_id?: number | null;
  status: RequirementPointStatus;
  sort?: number;
  case_count?: number;
  /** 点级专项用例数（不含 E2E）：覆盖判定口径 */
  point_case_count?: number;
  /** 该点是否被已有 E2E 用例的场景经过（链路覆盖，不等于点级覆盖） */
  link_covered?: number;
  comment_count?: number;
  test_point_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface RequirementComment {
  id: number;
  point_id: number;
  author?: string;
  content: string;
  created_at?: string;
}

export interface LinkedCase {
  id: number;
  title: string;
  priority?: string;
  module_name?: string;
}

export interface TestPoint {
  id?: number;
  title: string;
  category: string;
  detail: string;
  source: 'ai' | 'user' | string;
  /** 归属的需求点；null = 未归类 */
  requirement_point_id?: number | null;
  requirement_point_title?: string | null;
  /** 测试设计字段（迁移 100）：测试点是设计对象，不再只有一句 detail */
  priority?: string;
  technique?: string;
  precondition?: string;
  method?: string;
  test_data?: string;
  expected?: string;
  source_excerpt?: string;
  source_ref?: string;
  /** complete = 字段齐全且无未确认占位；incomplete = 需补齐；unknown = 存量行 */
  quality_status?: 'complete' | 'incomplete' | 'unknown';
  /** 纠偏合并随迁来源点标题（迁移 061）；空 = 本点直接提取/录入 */
  merged_from?: string | null;
  /** 画板溯源（迁移 077）：从原型画板提取的测试点记录来源画板；null = 文本提取/录入 */
  prototype_board_id?: number | null;
}

export interface PersistedTestPoint extends TestPoint {
  id: number;
  project_id: number;
  requirement_id: number;
}

export interface TestPointReview {
  coverage_rate: string;
  strengths: string[];
  gaps: string[];
  suggestions: string[];
}

export interface PersistedTestPointReview {
  review: TestPointReview | null;
  stale: boolean;
  updated_at?: string;
}

export interface GeneratedCase {
  title: string;
  precondition?: string;
  expected?: string;
  steps?: string[];
  priority?: RequirementPriority;
  type?: string;
  requirement_point_id?: number | null;
  /** 来源测试点在提交列表中的下标：测试点级覆盖统计口径 */
  test_point_index?: number | null;
  /** 来源测试点已落库 id：导入时写入 case_test_points */
  test_point_id?: number | null;
  /** 详细度问题（不阻塞导入，作为补生成与复核信号） */
  quality_issues?: string[];
  /** 事实性问题（数值截断/断言冲突/归属存疑/判定不唯一）：复核时默认不勾选，须人工确认 */
  blocking_issues?: string[];
  /** AI 受控提名的模块：生成时按项目模块清单校验，导入时服务端二次校验 */
  module_id?: number | null;
  module_name?: string | null;
  /** AI 受控提名的涉及端：生成时按项目启用端校验，导入时服务端二次校验；空数组 = 未提名 */
  endpoint_ids?: number[];
  endpoint_names?: string[];
  /** 业务场景 E2E 关联：非空表示该用例串起场景全链路，导入时写入 cases.scenario_id */
  scenario_id?: number | null;
  scenario_name?: string | null;
  scenario_point_count?: number;
  scenario_covered_point_count?: number;
  /** 生成类型：e2e=整链场景用例；point=点级用例 */
  case_kind?: 'e2e' | 'point';
  /** 落库查重命中：库内疑似重复用例的标题，带此标记的生成结果默认建议跳过导入 */
  duplicate_of?: string | null;
  /** 查重命中方式：exact/normalized=标题重复，similar=标题不同但内容高度相似 */
  duplicate_kind?: 'exact' | 'normalized' | 'similar' | null;
  /** kind=similar 时的复合相似度 0..1 */
  duplicate_similarity?: number | null;
  /** 服务端生成任务 id（导入时按用例写入溯源；补生成混合结果时每条各自归属） */
  generation_task_id?: number | null;
  [key: string]: unknown;
}

/** 预检：需求点链路上已落链的用例（覆盖由数据派生，落链即覆盖） */
export interface ExistingCaseBrief {
  id: number;
  title: string;
  priority?: string | null;
  status?: string | null;
}

export interface PointExistingCases {
  requirement_point_id: number;
  point_title: string;
  cases: ExistingCaseBrief[];
}

export interface CasePrecheck {
  /** e2e=已有整链 E2E 用例；point=关联需求点已有点级用例（缺省按 point 兼容旧调用） */
  mode?: 'point' | 'e2e';
  points?: PointExistingCases[];
  cases?: ExistingCaseBrief[];
  scenario?: { id: number; name: string };
  total_cases: number;
}

/** 落库查重命中项：index 对应生成结果数组下标 */
export interface CaseTitleDuplicate {
  index: number;
  case_id: number;
  title: string;
  /** exact=完全一致 normalized=去标点空格后一致 similar=标题不同但内容高度相似 */
  kind: 'exact' | 'normalized' | 'similar';
  /** kind=similar 时的复合相似度 0..1 */
  similarity?: number;
}

export interface RequirementPointInput {
  title: string;
  description: string;
  category: string;
  priority: RequirementPriority;
}

export interface RequirementImportPreview {
  name: string;
  source_file?: string;
  raw_content?: string;
  extract_mode?: string;
  errors?: string[];
  /** 原文整理提示（非错误）：原文被自动补齐了章节标题 */
  outline_notes?: string[];
  points: RequirementPointInput[];
}

/** 保存需求文档时回包里的整理摘要（服务端 outlineSummary） */
export interface RequirementOutlineSummary {
  /** 最终章节数（原文自带标题 + 自动新增） */
  section_count: number;
  /** 本次新增的标题行数 */
  inserted: number;
  /** 命中的识别规则键，与 outline.ts 的 OutlineRule 对应 */
  rules: string[];
  /** 命中章节上限，其后内容未整理 */
  truncated: boolean;
}

/** 原文整理出的章节：created 表示标题由本次整理新增 */
export interface RequirementOutlineHeading {
  level: number;
  title: string;
  created: boolean;
}

/** 原文整理预览（只读接口）：摘要 + 供保存前核对的章节清单 */
export interface RequirementOutlinePreview extends RequirementOutlineSummary {
  headings: RequirementOutlineHeading[];
  /** 章节清单达到上报上限，仅清单被截断，整理结果不受影响 */
  headings_truncated: boolean;
  /** 整理后原文的字符数（即落库长度） */
  chars: number;
}

export interface RequirementDocumentForm {
  name: string;
  version?: string;
  description?: string;
  /** 需求原文（Markdown）：留空表示该文档暂无原文，与导入一样按 NULL 落库 */
  raw_content?: string;
}

export interface RequirementPointForm {
  title: string;
  description?: string;
  priority: RequirementPriority;
  category?: string;
  code?: string;
}

export type AnnotationColor = 'yellow' | 'green' | 'blue' | 'pink';

/** 批注/留言的图片：字段与缺陷附件媒体组件对齐（name/stored_name/mime/size）。 */
export interface RequirementAnnotationAttachment {
  id: number;
  name: string;
  stored_name: string;
  mime: string;
  size: number;
  created_at?: string;
}

/** 原文批注：划重点（高亮）或选中评论；锚点=章节+字符区间，附引用与前后文用于漂移兜底 */
export interface RequirementAnnotation {
  id: number;
  requirement_id: number;
  section_id: string;
  section_title: string;
  quote: string;
  prefix: string;
  suffix: string;
  start_offset: number;
  end_offset: number;
  color: AnnotationColor;
  note: string;
  status: 'open' | 'resolved';
  user_id?: number | null;
  created_by: string;
  created_at?: string;
  updated_at?: string;
  comment_count?: number;
  attachments?: RequirementAnnotationAttachment[];
}

export interface AnnotationComment {
  id: number;
  annotation_id: number;
  user_id?: number | null;
  author: string;
  content: string;
  created_at?: string;
  attachments?: RequirementAnnotationAttachment[];
  /** 引用回复：被回复的留言 id 与作者（服务端 join 回填） */
  reply_to_id?: number | null;
  reply_to_author?: string | null;
}

export type ScenarioKind = 'main' | 'alternative' | 'exception';

export interface RequirementScenarioItem {
  id?: number;
  /** null = 未挂到需求点的自由步骤 */
  requirement_point_id: number | null;
  label: string;
  position?: number;
  point_title?: string | null;
  point_priority?: RequirementPriority | null;
  case_count?: number;
}

export interface RequirementScenario {
  id: number;
  requirement_id: number;
  name: string;
  kind: ScenarioKind;
  description: string;
  sort?: number;
  /** 步骤总数：同一需求点可在流程中重复出现，按步骤计。 */
  item_count: number;
  /** 去重后的关联需求点数：与 covered_point_count 同一分母。 */
  linked_count: number;
  covered_point_count: number;
  /** 点级覆盖：至少关联 1 个需求点，且关联点全部有点级专项用例（E2E 不计入；不代表整条流程被验证）。 */
  point_covered: boolean;
  /** 关联的 E2E 用例数：cases.scenario_id = 场景 id。 */
  e2e_case_count: number;
  /** E2E 覆盖：至少一条用例串起场景全链路。 */
  e2e_covered: boolean;
  items: RequirementScenarioItem[];
  created_at?: string;
  updated_at?: string;
}

/** AI 提取的场景草案（人工确认步骤归属后才落库） */
export interface ScenarioDraftStep {
  label: string;
  requirement_point_id: number | null;
  requirement_point_title: string | null;
}

export interface ScenarioDraft {
  name: string;
  kind: ScenarioKind;
  description: string;
  steps: ScenarioDraftStep[];
}

export interface ScenarioOverview {
  total: number;
  point_covered: number;
  point_rate: number;
  e2e_covered: number;
  e2e_rate: number;
  point_uncovered: Array<RequirementScenario & { requirement_name: string }>;
  e2e_uncovered: Array<RequirementScenario & { requirement_name: string }>;
  scenarios: Array<RequirementScenario & { requirement_name: string }>;
}

export interface ScenarioE2eBatchProgress {
  done: number;
  total: number;
  cases: number;
  failed: number;
}

export interface ScenarioE2eBatchFailure {
  scenario_id: number;
  scenario_name: string;
  error: string;
}

export interface ScenarioE2eBatchTask {
  task_id: number;
  requirement_id: number;
  status: 'running' | 'succeeded' | 'failed' | 'canceled';
  progress: ScenarioE2eBatchProgress;
  cases: GeneratedCase[];
  failures: ScenarioE2eBatchFailure[];
  error: string | null;
  consumed: boolean;
  created_at: string;
  finished_at: string | null;
}

export interface ScenarioExtractionProgress {
  done: number;
  total: number;
  scenarios: number;
  failed: number;
}

/** AI 场景提取任务：长文档耗时数分钟，后台执行，轮询进度并恢复未消费结果 */
export interface ScenarioExtractionTask {
  task_id: number;
  requirement_id: number;
  status: 'running' | 'succeeded' | 'failed' | 'canceled';
  progress: ScenarioExtractionProgress;
  scenarios: ScenarioDraft[];
  /** 失败分块的可读原因（成功结果仍可用） */
  failures: string[];
  error: string | null;
  consumed: boolean;
  created_at: string;
  finished_at: string | null;
}

/* ---------- 导入质量体检（第 0 层确定性 lint，与服务端 services/requirements/audit.ts 对齐） ---------- */

export type QualitySeverity = 'high' | 'medium' | 'low';

export type QualityIssueType =
  | 'pseudo_point'
  | 'dangling_reference'
  | 'too_short'
  | 'multi_rule'
  | 'category_missing'
  | 'duplicate_title'
  | 'priority_default';

export interface QualityIssue {
  /** null = 文档级问题（不挂到具体需求点） */
  point_id: number | null;
  point_title: string;
  type: QualityIssueType;
  severity: QualitySeverity;
  message: string;
  evidence: string;
  suggestion: string;
}

export interface AuditReport {
  total: number;
  issue_count: number;
  flagged_points: number;
  score: number;
  by_severity: { high: number; medium: number; low: number };
  by_type: Record<string, number>;
  issues: QualityIssue[];
}

export interface RequirementAuditResponse {
  requirement_id: number;
  name: string;
  checked_at: string;
  report: AuditReport;
}

/* ---------- AI 结构化纠偏（第 1 层导入 / 第 2 层存量补丁计划，与服务端对齐） ---------- */

export interface StructuredPoint {
  title: string;
  description: string;
  priority: RequirementPriority;
  category: string;
}

export interface StructureResult {
  points: StructuredPoint[];
  warnings: string[];
  shard_count: number;
}

export type FixOpType = 'update' | 'merge' | 'delete' | 'create' | 'split';

export interface FixOpFields {
  title?: string;
  description?: string;
  priority?: string;
  category?: string;
}

export interface FixOp {
  op: FixOpType;
  point_id?: number;
  point_title?: string;
  fields?: FixOpFields;
  /** update/merge 的旧值快照（仅变化的字段），供 diff 渲染 */
  old?: FixOpFields;
  /** create 的新需求点 */
  point?: StructuredPoint;
  /** split 的拆分结果（第一条回写原点保住挂载关系，其余按顺序新建） */
  points?: StructuredPoint[];
  /** merge 被并入主点的需求点 */
  absorb_ids?: number[];
  absorb_titles?: string[];
  reason: string;
  evidence?: string;
  /** 目标点已人工确认：默认不勾选，应用时服务端强校验 */
  on_confirmed?: boolean;
}

export interface FixPlanSummary {
  existing: number;
  ai_points: number;
  /** AI 点与现有点成功配对的数量（标题精确 + 语义匹配） */
  matched: number;
  updates: number;
  creates: number;
  deletes: number;
  merges: number;
  /** merge 被吸收的需求点条数 */
  absorbed: number;
  /** split 应用后的操作条数 */
  splits: number;
  untouched: number;
  /** 应用全部操作后需求点的净变化（create 为正，delete/merge 吸收为负） */
  net: number;
  warnings: string[];
  /** 本次是否命中缓存（未重新调用模型） */
  cached?: boolean;
  /** 缓存计划的生成时间（仅计划级缓存命中时携带） */
  cached_at?: string;
}

export interface FixPlan {
  ops: FixOp[];
  summary: FixPlanSummary;
}

/** 体检驱动纠偏计划响应：plan 之外附带构建时的体检基线，供应用后复检对比 */
export interface QualityFixPlanResponse {
  requirement_id: number;
  name: string;
  plan: FixPlan;
  audit: { total: number; issue_count: number; score: number };
}

export interface ApplyPlanResult {
  updated: number;
  created: number;
  deleted: number;
  merged: number;
  /** merge 被吸收的需求点条数 */
  absorbed: number;
  /** split 应用后的操作条数 */
  splits: number;
  skipped: string[];
}

/** 用例生成后台任务视图（/ai/case-generation-tasks 返回结构） */
export interface CaseGenerationTaskView {
  id: number;
  project_id: number;
  status: 'running' | 'succeeded' | 'failed' | 'canceled';
  error: string | null;
  progress: { done: number; total: number; cases: number };
  cases: GeneratedCase[] | null;
  failures: string[];
  origin: string;
  requirement_id: number | null;
  points: Array<{
    point: string; category: string; detail?: string;
    priority?: string; technique?: string; precondition?: string; method?: string;
    test_data?: string; expected?: string; source_excerpt?: string; source_ref?: string;
    quality_status?: string; test_point_id?: number | null;
  }>;
  /** 本次生成覆盖的需求点 id：工作台按范围恢复时校验，避免展示其他需求点的旧用例 */
  scope_point_ids?: number[];
  /** 本次覆盖的需求文档 id；跨文档批量时 >1 */
  requirement_ids?: number[];
  /** include_coverage=1 时返回：每个需求点生成了多少条 */
  point_coverage?: Array<{ point_id: number; title: string; cases: number }>;
  requirement_coverage_complete?: boolean;
  /** include_coverage=1 时返回：每个测试点生成了多少条（index = 提交列表下标） */
  test_point_coverage?: Array<{
    index: number;
    test_point_id: number | null;
    title: string;
    requirement_point_id: number | null;
    cases: number;
  }>;
  coverage_complete?: boolean;
  consumed: boolean;
}
