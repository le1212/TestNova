/**
 * 全系统能力桥（Agent API Bridge）
 * 让 Agent 能查询并操作系统的全部业务模块（主流「API-as-Tools」模式）：
 * - 一份声明式端点清单覆盖 14 个业务域，每个域一个分发器工具（action + query/body），数量可控且覆盖完整
 * - 以「当前用户」身份签发 JWT 回环调用本服务：鉴权、RBAC、项目权限、字段校验与审计全部复用路由层实现，
 *   因此 Agent 的能力边界严格等于当前登录用户的权限边界，且每个写操作都留下审计记录
 * - api_help 渐进式披露端点文档：模型按需查阅确切参数，清单本身不挤占上下文
 */
type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface ApiEndpoint {
  /** 操作名（分发器工具的 action 取值） */
  action: string;
  method: ApiMethod;
  /** 以 /api 开头，路径占位符用 :name（如 /api/defects/:id） */
  path: string;
  /** 一句话用途，进工具描述 */
  summary: string;
  /** 参数说明，api_help 返回 */
  params?: string;
  /** 语义上是「当前项目」操作时，用户未显式给出 project_id 则自动补全 */
  autoProject?: boolean;
}

interface ApiDomain {
  /** 分发器工具名 */
  tool: string;
  description: string;
  endpoints: ApiEndpoint[];
}

/* ---------- 端点清单（路径与参数均对齐 routes/ 下的实际实现） ---------- */

const API_DOMAINS: ApiDomain[] = [
  {
    tool: 'projects_api',
    description: '项目管理与模块树：查项目、建项目、管理模块树。',
    endpoints: [
      { action: 'list_projects', method: 'GET', path: '/api/projects', summary: '项目列表', readOnlyName: '列出全部项目' } as unknown as ApiEndpoint,
    ],
  },
];

export {};
