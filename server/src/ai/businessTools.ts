/** 操作项目、用例、需求和执行数据的 Agent 工具。 */
import { asyncDb, now } from '../db.js';
import {
  findProjectRequirementRaw,
  findRequirementRowAsync,
  insertRequirementDocumentFull,
  updateRequirementDocument as updateRequirementDocumentRow,
} from '../modules/requirements/public.js';
import {
  applyFixPlan,
  auditRequirementPoints,
  findPointOwnerAsync,
  insertRequirementPointComment,
  insertRequirementPointFull,
  listRequirementPointsForScopeAsync,
  markRequirementAnalysisStale,
  nextRequirementPointSort,
  normalizeCategory,
  projectEndpointsAsync,
  updateRequirementPointFull,
} from '../modules/requirements/index.js';
import { findModuleInProject, listProjectModuleBriefRows } from '../modules/modtree/public.js';
import { insertCase, splitSteps } from '../modules/cases/index.js';
import { insertReport } from '../repositories/reports.js';
import { listRequirementPageForMcp } from '../repositories/mcpTools.js';
import { scheduleProjectIndex } from './rag.js';
import { logAudit } from '../modules/platform/public.js';
import { assignGeneratedCaseIdentifier, resolveEndpointTerms, setCaseEndpoints } from '../modules/cases/public.js';
import { ensureModulePath } from '../services/modules.js';
import type { AgentTool, ToolContext, ToolResult } from './types.js';

function projectId(ctx: ToolContext): number | null {
  return ctx.projectId ? Number(ctx.projectId) : null;
}

/** 需求文档/需求点/评论的维护角色口径与路由一致：admin/member。 */
function mayEditRequirement(ctx: ToolContext): boolean {
  return ctx.userRole === 'admin' || ctx.userRole === 'member';
}

const listRequirementsTool: AgentTool = {
  name: 'list_requirements',
  description: '查询当前项目的需求文档及其需求点数量。需要确定将补充内容写入哪个需求时使用。',
  inputSchema: { type: 'object', properties: {} },
  isReadOnly: () => true,
  async call(_input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return { success: false, error: '缺少当前项目' };
    const page = await listRequirementPageForMcp(pid, 10_000, 0);
    const rows = page.rows.map((row) => ({
      id: row.id,
      name: row.name,
      version: row.version,
      description: row.description,
      updated_at: row.updated_at,
      point_count: row.point_count,
    }));
    return { success: true, data: rows };
  },
};

const createRequirementTool: AgentTool = {
  name: 'create_requirement_document',
  description: '仅在用户明确要求保存/写入时，新建需求管理中的需求文档。',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: '需求文档名称' },
      description: { type: 'string', description: '需求说明正文' },
      version: { type: 'string', description: '版本号，可省略' },
    },
    required: ['name'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    const name = String(input.name || '').trim();
    if (!pid) return { success: false, error: '缺少当前项目' };
    if (!name) return { success: false, error: '需求文档名称不能为空' };
    const id = await insertRequirementDocumentFull({
      projectId: pid,
      name,
      version: String(input.version || ''),
      description: String(input.description || ''),
      createdBy: ctx.userId || 'AI Agent',
      endpointId: null,
      rawContent: null,
    });
    scheduleProjectIndex(pid);
    logAudit(ctx.userId || 'ai-agent', 'ai_requirement_create', `req:${id}`, name);
    return { success: true, data: { id, name, location: '需求管理' } };
  },
};

const appendRequirementPointsTool: AgentTool = {
  name: 'append_requirement_points',
  description: '仅在用户明确要求保存/补充时，向指定需求文档追加需求点，不覆盖已有需求点。',
  inputSchema: {
    type: 'object',
    properties: {
      requirement_id: { type: 'integer', description: '目标需求文档 ID' },
      points: {
        type: 'array',
        description: '要追加的需求点数组',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' }, description: { type: 'string' }, priority: { type: 'string' }, category: { type: 'string' }, status: { type: 'string' },
          },
          required: ['title'],
        },
      },
    },
    required: ['requirement_id', 'points'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return { success: false, error: '缺少当前项目' };
    const requirementId = Number(input.requirement_id);
    const points = Array.isArray(input.points) ? input.points : [];
    const requirement = await findProjectRequirementRaw(requirementId, pid);
    if (!requirement) return { success: false, error: '目标需求文档不存在或不属于当前项目' };
    const endpoints = await projectEndpointsAsync(pid);
    let sort = await nextRequirementPointSort(requirementId);
    const ids: number[] = [];
    await asyncDb.tx(async (tx) => {
      for (const raw of points) {
        const title = String(raw?.title || '').trim();
        if (!title) continue;
        const normalized = normalizeCategory(String(raw.category || ''), endpoints);
        const id = await insertRequirementPointFull({
          requirementId,
          title,
          description: String(raw.description || ''),
          priority: ['P0', 'P1', 'P2', 'P3'].includes(raw.priority) ? raw.priority : 'P2',
          category: normalized.category,
          code: null,
          endpointId: normalized.endpointId,
          businessDomainId: null,
          status: ['open', 'clarifying', 'confirmed'].includes(raw.status) ? raw.status : 'open',
          sort: ++sort,
        }, tx);
        ids.push(id);
      }
    });
    scheduleProjectIndex(pid!);
    logAudit(ctx.userId || 'ai-agent', 'ai_requirement_points_append', `req:${requirementId}`, `新增 ${ids.length} 个需求点`);
    return { success: true, data: { count: ids.length, ids, location: '需求管理' } };
  },
};

const createCasesTool: AgentTool = {
  name: 'create_test_cases',
  description:
    '仅在用户明确要求保存/写入时，将生成的测试用例写入用例库；可指定模块（module_id 或 module_path，路径不存在会自动创建）、关联需求点，并可为每条用例标注涉及端。不确定项目端清单时先用 get_project_context 查询，禁止编造端名。',
  inputSchema: {
    type: 'object',
    properties: {
      module_id: { type: 'integer', description: '目标模块 ID，可省略' },
      module_path: { type: 'string', description: '目标模块路径，如「门店端 / 员工管理」，分隔符可用 / 或 >；未知模块 ID 时优先给路径' },
      requirement_point_id: { type: 'integer', description: '关联需求点 ID，可省略' },
      cases: {
        type: 'array', description: '测试用例数组', items: {
          type: 'object', properties: {
            title: { type: 'string' }, precondition: { type: 'string' }, steps: { type: 'array', items: { type: 'string' }, description: '每个元素一个步骤，不要自带序号' }, expected: { type: 'string' }, priority: { type: 'string' }, type: { type: 'string' }, tags: { type: 'array' },
            endpoints: { type: 'array', items: { type: 'string' }, description: '该条用例的涉及端（端名称/标识/端 ID，取自适用端清单，可多选）；确实无法判断才省略' },
          }, required: ['title'],
        },
      },
    },
    required: ['cases'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return { success: false, error: '缺少当前项目' };
    const cases = Array.isArray(input.cases) ? input.cases : [];
    let moduleId = input.module_id ? Number(input.module_id) : null;
    if (moduleId && !(await findModuleInProject(moduleId, pid))) return { success: false, error: '目标模块不存在或不属于当前项目' };
    let moduleLabel: string | null = null;
    if (moduleId) {
      moduleLabel = (await listProjectModuleBriefRows(pid)).find((row) => Number(row.id) === moduleId)?.name || null;
    } else if (String(input.module_path || '').trim()) {
      // AI 拿不到模块 ID 列表，按路径解析（复用已有节点、按需创建）与页面回填语义一致。
      const pathNames = String(input.module_path).split(/\s*[/>＞／]\s*/);
      const resolved = await ensureModulePath(pid, pathNames);
      moduleId = resolved.module_id;
      moduleLabel = resolved.modules.map((node) => node.name).join(' / ') || null;
    }
    const requirementPointId = input.requirement_point_id ? Number(input.requirement_point_id) : null;
    // 点级端继承：与 /cases/import-ai 同语义——需求点自带的端（数据事实）优先于模型按内容的提名
    let inheritedEndpointId: number | null = null;
    if (requirementPointId) {
      const pointRow = await findPointOwnerAsync(requirementPointId);
      if (pointRow && Number(pointRow.project_id) === pid) {
        inheritedEndpointId = pointRow.endpoint_id ? Number(pointRow.endpoint_id) : null;
      }
    }
    const ids: number[] = [];
    const failed: Array<{ title: string; reason: string }> = [];
    const endpointStats = { nominated: 0, inherited: 0, none: 0 };
    await asyncDb.tx(async () => {
      for (const raw of cases) {
        const title = String(raw?.title || '').trim();
        if (!title) continue;
        const nominated = await resolveEndpointTerms(pid, raw.endpoints);
        if (!nominated.ok) {
          // 端名清单外一律整条拒绝并回报可用端，避免静默丢端后用户反复追问
          failed.push({ title, reason: nominated.error });
          continue;
        }
        const effectiveEndpointIds = inheritedEndpointId ? [inheritedEndpointId] : nominated.ids;
        if (inheritedEndpointId) endpointStats.inherited += 1;
        else if (nominated.ids.length) endpointStats.nominated += 1;
        else endpointStats.none += 1;
        const result = await insertCase({
          external_id: null,
          project_id: pid,
          module_id: moduleId,
          requirement_point_id: requirementPointId,
          endpoint_id: null,
          business_domain_id: null,
          title,
          priority: ['P0', 'P1', 'P2', 'P3'].includes(raw.priority) ? raw.priority : 'P2',
          type: String(raw.type || '功能'),
          tags: JSON.stringify(Array.isArray(raw.tags) ? raw.tags.map(String) : []),
          precondition: String(raw.precondition || ''),
          steps: JSON.stringify(splitSteps(raw.steps ?? [])),
          expected: String(raw.expected || ''),
          author: ctx.userId || 'AI Agent',
          author_user_id: null,
          status: 'active',
          custom: '{}',
        });
        const caseId = Number(result);
        await assignGeneratedCaseIdentifier(pid, moduleId, caseId);
        if (effectiveEndpointIds.length) await setCaseEndpoints(caseId, effectiveEndpointIds);
        ids.push(caseId);
      }
    });
    scheduleProjectIndex(pid);
    const endpointAssigned = endpointStats.nominated + endpointStats.inherited;
    logAudit(
      ctx.userId || 'ai-agent',
      'ai_cases_create',
      `project:${pid}`,
      `新增 ${ids.length} 条用例${moduleLabel ? `（模块：${moduleLabel}）` : ''}${endpointAssigned ? `，涉及端标注 ${endpointAssigned} 条` : ''}`
    );
    return {
      success: true,
      data: {
        count: ids.length,
        ids,
        module_id: moduleId,
        module: moduleLabel,
        endpoints: endpointStats,
        ...(failed.length ? { failed } : {}),
        location: '用例库',
      },
    };
  },
};

const saveReportTool: AgentTool = {
  name: 'save_test_report',
  description: '仅在用户明确要求保存时，将生成的测试报告写入“测试报告”菜单。',
  inputSchema: {
    type: 'object',
    properties: { name: { type: 'string' }, content: { type: 'string' }, summary: { type: 'string' }, version_id: { type: 'integer' }, round_id: { type: 'integer' } },
    required: ['name', 'content'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    const name = String(input.name || '').trim();
    const content = String(input.content || '').trim();
    if (!pid) return { success: false, error: '缺少当前项目' };
    if (!name || !content) return { success: false, error: '报告名称和内容不能为空' };
    const id = await insertReport({
      projectId: pid,
      versionId: input.version_id ? Number(input.version_id) : null,
      roundId: input.round_id ? Number(input.round_id) : null,
      name,
      summary: String(input.summary || ''),
      content,
      createdBy: ctx.userId || 'AI Agent',
      updatedAt: now(),
    });
    logAudit(ctx.userId || 'ai-agent', 'ai_report_save', `report:${id}`, name);
    return { success: true, data: { id, name, location: '测试报告' } };
  },
};

/** 允许 Agent 打开的站内路径白名单（与前端路由一一对应，防止模型拼出任意地址） */
const PAGE_PATH_PATTERNS: RegExp[] = [
  /^\/projects$/,
  /^\/cases$/,
  /^\/cases\/new$/,
  /^\/cases\/\d+(\/edit)?$/,
  /^\/requirements$/,
  /^\/collaboration$/,
  /^\/versions$/,
  /^\/versions\/\d+$/,
  /^\/execute\/\d+(\?case_id=\d+)?$/,
  /^\/stats$/,
  /^\/reports$/,
  /^\/records$/,
  /^\/defects$/,
  /^\/defects\/new$/,
  /^\/defects\/\d+$/,
  /^\/defects\/analytics$/,
  /^\/apitest$/,
  /^\/automation$/,
  /^\/ai$/,
];

const openPageTool: AgentTool = {
  name: 'open_page',
  description:
    '在用户浏览器的新标签页中打开系统页面（执行页、版本详情、用例库、需求、缺陷、报表等）。' +
    '当用户要求打开/进入/跳转某个页面时使用：先用查询工具定位目标 ID（如用 list_versions_rounds 找到最近执行的轮次 ID），再调用本工具传入 path。' +
    '只调用一次，调用成功即代表页面已打开，无需重复调用或向用户确认。',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '站内路径，如 /execute/12（轮次 12 的执行页，可加 ?case_id=34 直达用例）、/versions/3（版本详情）、/cases、/requirements、/defects、/reports' },
      label: { type: 'string', description: '页面的一句话说明，如「V1.2 第 2 轮执行」，会展示给用户' },
    },
    required: ['path'],
  },
  isReadOnly: () => true,
  call(input: any): ToolResult {
    // 模型偶尔会传完整 URL：剥掉同源前缀后再走白名单校验
    const path = String(input.path || '').trim().replace(/^https?:\/\/[^/]+/i, '');
    if (!PAGE_PATH_PATTERNS.some((re) => re.test(path))) {
      return {
        success: false,
        error: `不支持打开「${path || '空路径'}」。path 必须是以下站内路径之一：/execute/{轮次ID}、/versions/{版本ID}、/cases、/cases/{用例ID}、/requirements、/collaboration、/defects、/defects/{缺陷ID}、/stats、/reports、/records、/apitest、/automation、/projects、/ai`,
      };
    }
    return { success: true, data: { url: path, label: String(input.label || '').trim().slice(0, 60) || null } };
  },
};

const updateRequirementDocumentTool: AgentTool = {
  name: 'update_requirement_document',
  description: '更新需求文档的名称/版本号/说明（只更新提供的字段）。仅在用户明确要求修改需求时使用。',
  inputSchema: {
    type: 'object',
    properties: {
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      name: { type: 'string', description: '新名称，可省略' },
      version: { type: 'string', description: '新版本号，可省略' },
      description: { type: 'string', description: '新需求说明正文，可省略' },
    },
    required: ['requirement_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return { success: false, error: '缺少当前项目' };
    if (!mayEditRequirement(ctx)) return { success: false, error: '没有修改需求文档的权限' };
    const requirementId = Number(input.requirement_id);
    const current = await findRequirementRowAsync(requirementId);
    if (!current || Number(current.project_id) !== pid) return { success: false, error: `未找到需求文档 #${requirementId}` };
    const name = input.name !== undefined ? String(input.name).trim() : current.name;
    const version = input.version !== undefined ? String(input.version).trim() : current.version;
    const description = input.description !== undefined ? String(input.description) : current.description;
    if (!name) return { success: false, error: '需求文档名称不能为空' };
    await updateRequirementDocumentRow({
      id: requirementId,
      name,
      version: version ?? null,
      description: description ?? null,
      endpointId: current.endpoint_id == null ? null : Number(current.endpoint_id),
      rawContent: current.raw_content == null ? null : String(current.raw_content),
      updatedAt: now(),
    });
    scheduleProjectIndex(pid);
    logAudit(ctx.userId || 'ai-agent', 'ai_requirement_update', `req:${requirementId}`, name);
    return { success: true, data: { requirement_id: requirementId, name, location: '需求管理' } };
  },
};

const updateRequirementPointTool: AgentTool = {
  name: 'update_requirement_point',
  description: '更新需求点的内容或状态（只更新提供的字段）。状态可选 open（待澄清）/ clarifying（澄清中）/ confirmed（已确认）。仅在用户明确要求时使用。',
  inputSchema: {
    type: 'object',
    properties: {
      point_id: { type: 'integer', description: '需求点 ID' },
      title: { type: 'string', description: '新标题，可省略' },
      description: { type: 'string', description: '新描述，可省略' },
      priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '新优先级，可省略' },
      category: { type: 'string', description: '新分类，可省略' },
      status: { type: 'string', enum: ['open', 'clarifying', 'confirmed'], description: '新状态，可省略' },
    },
    required: ['point_id'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return { success: false, error: '缺少当前项目' };
    if (!mayEditRequirement(ctx)) return { success: false, error: '没有修改需求点的权限' };
    const pointId = Number(input.point_id);
    const current = await findPointOwnerAsync(pointId);
    if (!current || Number(current.project_id) !== pid) return { success: false, error: `未找到需求点 #${pointId}` };
    const title = input.title !== undefined ? String(input.title).trim() : current.title;
    if (!title) return { success: false, error: '需求点标题不能为空' };
    const description = input.description !== undefined ? String(input.description) : current.description;
    const priority = input.priority !== undefined ? input.priority : current.priority;
    const category = input.category !== undefined ? String(input.category) : current.category;
    const status = input.status !== undefined ? input.status : current.status;
    await updateRequirementPointFull({
      id: pointId,
      title,
      description: description ?? '',
      priority,
      category: category ?? null,
      code: current.code == null ? null : String(current.code),
      endpointId: current.endpoint_id == null ? null : Number(current.endpoint_id),
      businessDomainId: current.business_domain_id == null ? null : Number(current.business_domain_id),
      status,
      updatedAt: now(),
    });
    await markRequirementAnalysisStale(Number(current.requirement_id), pointId);
    scheduleProjectIndex(pid);
    logAudit(ctx.userId || 'ai-agent', 'ai_requirement_point_update', `point:${pointId}`, title);
    return { success: true, data: { point_id: pointId, requirement_id: current.requirement_id, title, status, location: '需求管理' } };
  },
};

const addRequirementPointCommentTool: AgentTool = {
  name: 'add_requirement_point_comment',
  description: '给需求点添加讨论评论（不发送站内通知）。仅在用户明确要求留言/记录讨论时使用。',
  inputSchema: {
    type: 'object',
    properties: {
      point_id: { type: 'integer', description: '需求点 ID' },
      content: { type: 'string', description: '评论内容（最多 2000 字）' },
    },
    required: ['point_id', 'content'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return { success: false, error: '缺少当前项目' };
    if (!mayEditRequirement(ctx)) return { success: false, error: '没有评论需求点的权限' };
    const pointId = Number(input.point_id);
    const point = await findPointOwnerAsync(pointId);
    if (!point || Number(point.project_id) !== pid) return { success: false, error: `未找到需求点 #${pointId}` };
    const content = String(input.content || '').trim().slice(0, 2000);
    if (!content) return { success: false, error: '评论内容不能为空' };
    await insertRequirementPointComment(pointId, ctx.userId || 'AI Agent', content);
    logAudit(ctx.userId || 'ai-agent', 'ai_requirement_point_comment', `point:${pointId}`, content.slice(0, 80));
    return { success: true, data: { point_id: pointId, location: '需求管理' } };
  },
};

const auditRequirementsTool: AgentTool = {
  name: 'audit_requirements',
  description: '需求导入质量体检：对指定需求文档跑确定性规则（章节伪需求点、内容缺失引用、描述过短、一点多义、未分类、疑似重复、优先级未校准），返回健康分与问题清单。修复需求前先调用它定位问题。',
  inputSchema: {
    type: 'object',
    properties: { requirement_id: { type: 'integer', description: '需求文档 ID' } },
    required: ['requirement_id'],
  },
  isReadOnly: () => true,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return { success: false, error: '缺少当前项目' };
    const requirementId = Number(input.requirement_id);
    const doc = await findProjectRequirementRaw(requirementId, pid);
    if (!doc) return { success: false, error: `未找到需求文档 #${requirementId}` };
    const points = (await listRequirementPointsForScopeAsync(requirementId)).map((point) => ({
      id: point.id,
      title: point.title,
      description: point.description,
      priority: point.priority,
      category: point.category,
    }));
    const report = auditRequirementPoints(points as any);
    return {
      success: true,
      data: {
        requirement_id: requirementId,
        requirement_name: doc.name,
        健康分: report.score,
        需求点数: report.total,
        问题数: report.issue_count,
        严重度分布: report.by_severity,
        // 工具结果有截断上限，只回传前 20 条，其余按类型分布概括
        issues: report.issues.slice(0, 20),
        issues_truncated: Math.max(0, report.issues.length - 20),
        by_type: report.by_type,
      },
    };
  },
};

const applyRequirementFixesTool: AgentTool = {
  name: 'apply_requirement_fixes',
  description: '按操作清单批量纠偏需求点（更新字段 / 删除伪需求点 / 新增拆分点），事务执行、逐条校验、create 按标题去重。仅在用户明确要求修复需求时使用；已确认需求点的改动必须传 on_confirmed=true。',
  inputSchema: {
    type: 'object',
    properties: {
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      ops: {
        type: 'array',
        description: '操作清单，最多 300 条',
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['update', 'delete', 'create'], description: '操作类型' },
            point_id: { type: 'integer', description: 'update/delete 的需求点 ID' },
            fields: {
              type: 'object',
              description: 'update 的新字段（只提供要改的）',
              properties: {
                title: { type: 'string' }, description: { type: 'string' },
                priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] }, category: { type: 'string' },
              },
            },
            point: {
              type: 'object',
              description: 'create 的新需求点',
              properties: {
                title: { type: 'string' }, description: { type: 'string' },
                priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] }, category: { type: 'string' },
              },
            },
            on_confirmed: { type: 'boolean', description: '目标点已被人工确认时必须为 true 才允许改动' },
          },
          required: ['op'],
        },
      },
    },
    required: ['requirement_id', 'ops'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return { success: false, error: '缺少当前项目' };
    if (!mayEditRequirement(ctx)) return { success: false, error: '没有修改需求点的权限' };
    const requirementId = Number(input.requirement_id);
    const doc = await findProjectRequirementRaw(requirementId, pid);
    if (!doc) return { success: false, error: `未找到需求文档 #${requirementId}` };
    const ops = Array.isArray(input.ops) ? input.ops : [];
    if (!ops.length) return { success: false, error: '缺少操作清单' };
    if (ops.length > 300) return { success: false, error: '单次操作过多，请分批提交' };
    const result = await applyFixPlan(requirementId, ops, ctx.userId || 'ai-agent');
    scheduleProjectIndex(pid);
    return {
      success: true,
      data: {
        requirement_id: requirementId,
        更新: result.updated,
        新增: result.created,
        删除: result.deleted,
        跳过: result.skipped.slice(0, 10),
        location: '需求管理',
      },
    };
  },
};

export function getBusinessTools(): AgentTool[] {
  return [
    listRequirementsTool, createRequirementTool, updateRequirementDocumentTool,
    appendRequirementPointsTool, updateRequirementPointTool, addRequirementPointCommentTool,
    auditRequirementsTool, applyRequirementFixesTool,
    createCasesTool, saveReportTool, openPageTool,
  ];
}
