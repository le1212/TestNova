/** 接口流程编排的纯数据模型：步骤类型、默认节点、source JSON 解析/序列化。 */
/** 与引擎 ApiFlowStep（scenarioRunner.ts）对齐的编辑器行对象。
 * type：request（缺省兼容旧格式）/ condition 条件控制器 / loop 循环控制器 / wait 等待。
 * 控制器节点仅携带 type 专属字段；roundtrip 必须原样保留，否则会把控制器破坏成请求。 */
export interface ApiFlowStep {
  type: 'request' | 'condition' | 'loop' | 'wait';
  enabled?: boolean;
  /** 引擎失败策略：continue=失败继续后续步骤（编辑器不提供输入，roundtrip 透传） */
  on_error?: 'stop' | 'continue';
  name: string;
  // request 专属（控制器节点不携带）
  method?: string;
  url?: string;
  /** 挂接的接口定义（「从接口定义插入」写入；定义详情「引用」页签以此识别场景引用） */
  definition_id?: number;
  headers?: Array<{ key: string; value: string; enabled: boolean }>;
  body?: string;
  body_type?: string;
  assertions?: Array<{ kind?: string; path?: string; operator?: string; value?: string; expression?: string }>;
  extracts?: Array<{ key: string; path: string }>;
  // condition 专属：left/operator/right（支持 {{变量}} 插值）
  condition?: { left: string; operator: string; right: string };
  // loop 专属（max_count 为引擎 while/forEach 的轮次上限，编辑器不提供输入但必须透传保留）
  loop?: { mode: 'count' | 'while' | 'forEach'; count?: number; condition?: { left: string; operator: string; right: string }; list_var?: string; item_var?: string; max_count?: number };
  // wait 专属
  ms?: number;
  // 控制器子步骤（编辑器只支持一层嵌套的子 request 序列，与引擎递归兼容）
  children?: ApiFlowStep[];
}

export interface ApiDefinitionLite {
  id: number;
  name: string;
  method: string;
  path: string;
  headers: string;
  body: string;
  body_type: string;
}

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
export const METHOD_COLOR: Record<string, string> = {
  GET: '#2e8b57', POST: '#d98e32', PUT: '#2f4a7d', PATCH: '#7a8494',
  DELETE: '#c0392b', HEAD: '#8a8f98', OPTIONS: '#8a8f98',
};
export const BODY_TYPES = ['none', 'json', 'form', 'multipart', 'xml', 'html', 'text'];
export const OPERATOR_OPTIONS = [
  { value: 'equals', label: '等于' },
  { value: 'not_equals', label: '不等于' },
  { value: 'contains', label: '包含' },
  { value: 'exists', label: '存在' },
  { value: 'gt', label: '大于' },
  { value: 'lt', label: '小于' },
];

export function emptyApiStep(): ApiFlowStep {
  return { type: 'request', name: '', method: 'GET', url: '', headers: [{ key: '', value: '', enabled: true }], body: '', body_type: 'none', assertions: [], extracts: [] };
}

export function emptyConditionStep(): ApiFlowStep {
  return { type: 'condition', name: '', condition: { left: '', operator: 'equals', right: '' }, children: [] };
}

export function emptyLoopStep(): ApiFlowStep {
  return { type: 'loop', name: '', loop: { mode: 'count', count: 2 }, children: [] };
}

export function emptyWaitStep(): ApiFlowStep {
  return { type: 'wait', name: '', ms: 500 };
}

/** 条件对象 parse（控制器 condition/loop.condition 共用）。 */
function parseFlowCondition(raw: unknown): { left: string; operator: string; right: string } | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const condition = raw as Record<string, unknown>;
  if (condition.left === undefined && condition.right === undefined) return undefined;
  return { left: String(condition.left ?? ''), operator: String(condition.operator || 'equals'), right: String(condition.right ?? '') };
}

/** 请求类节点 parse（request 与控制器 children 共用）。 */
function parseStepNode(raw: Record<string, unknown>): ApiFlowStep {
  const headers = Array.isArray(raw.headers)
    ? (raw.headers as Array<Record<string, unknown>>).map((h) => ({
      key: String(h?.key ?? ''),
      value: String(h?.value ?? ''),
      enabled: h?.enabled !== false,
    }))
    : [];
  const assertions = Array.isArray(raw.assertions)
    ? (raw.assertions as Array<Record<string, unknown>>).map((a) => ({
      kind: a?.kind === undefined ? undefined : String(a.kind),
      path: a?.path === undefined ? undefined : String(a.path),
      operator: a?.operator === undefined ? undefined : String(a.operator),
      value: a?.value === undefined ? undefined : String(a.value),
      expression: a?.expression === undefined ? undefined : String(a.expression),
    }))
    : [];
  const extracts = Array.isArray(raw.extracts)
    ? (raw.extracts as Array<Record<string, unknown>>).map((e) => ({
      key: String(e?.key ?? ''),
      path: String(e?.path ?? ''),
    }))
    : [];
  const typeRaw = String(raw.type || 'request');
  const type: ApiFlowStep['type'] = ['request', 'condition', 'loop', 'wait'].includes(typeRaw) ? typeRaw as ApiFlowStep['type'] : 'request';
  const loopRaw = (raw.loop ?? undefined) as Record<string, unknown> | undefined;
  const rawDefinitionId = Number(raw.definition_id);
  return {
    type,
    enabled: raw.enabled === undefined ? undefined : raw.enabled !== false,
    on_error: raw.on_error === 'continue' ? 'continue' as const : undefined,
    name: raw.name === undefined || raw.name === null ? '' : String(raw.name),
    method: typeof raw.method === 'string' && METHODS.includes(raw.method.toUpperCase()) ? raw.method.toUpperCase() : 'GET',
    url: String(raw.url ?? ''),
    definition_id: Number.isInteger(rawDefinitionId) && rawDefinitionId > 0 ? rawDefinitionId : undefined,
    headers,
    body: typeof raw.body === 'string' ? raw.body : (raw.body === undefined || raw.body === null ? '' : JSON.stringify(raw.body)),
    body_type: String(raw.body_type ?? 'none'),
    assertions,
    extracts,
    condition: type === 'condition' ? (parseFlowCondition(raw.condition) ?? { left: '', operator: 'equals', right: '' }) : undefined,
    loop: type === 'loop' && loopRaw ? {
      mode: (['count', 'while', 'forEach'].includes(String(loopRaw.mode)) ? String(loopRaw.mode) : 'count') as 'count' | 'while' | 'forEach',
      count: loopRaw.count === undefined ? undefined : Number(loopRaw.count),
      condition: parseFlowCondition(loopRaw.condition),
      list_var: loopRaw.list_var === undefined ? undefined : String(loopRaw.list_var),
      item_var: loopRaw.item_var === undefined ? undefined : String(loopRaw.item_var),
      max_count: loopRaw.max_count === undefined ? undefined : Number(loopRaw.max_count),
    } : undefined,
    ms: type === 'wait' ? Number(raw.ms ?? 500) : undefined,
    children: type === 'condition' || type === 'loop'
      ? (Array.isArray(raw.children) ? (raw.children as Array<Record<string, unknown>>).map(parseStepNode) : [])
      : undefined,
  };
}

/** source（{steps:[...]} JSON）→ 编辑器行对象（容错：非法 JSON 返回空数组）。 */
export function parseApiFlowSource(source: string): ApiFlowStep[] {
  try {
    const parsed = JSON.parse(source) as { steps?: unknown };
    if (!Array.isArray(parsed.steps)) return [];
    return parsed.steps.map((raw) => parseStepNode((raw ?? {}) as Record<string, unknown>));
  } catch {
    return [];
  }
}

/** 条件对象 stringify（控制器共用）；三分支全空则丢弃（引擎空条件=恒成立）。 */
function stringifyFlowCondition(condition?: { left: string; operator: string; right: string }): Record<string, unknown> | null {
  if (!condition) return null;
  const hasAny = String(condition.left).trim() || String(condition.right).trim();
  if (!hasAny) return null;
  return { left: condition.left, operator: condition.operator || 'equals', right: condition.right };
}

/** 请求类节点 stringify。 */
function stringifyStepNode(step: ApiFlowStep): Record<string, unknown> {
  const headers = step.headers ?? [];
  const assertions = step.assertions ?? [];
  const extracts = step.extracts ?? [];
  const body = step.body ?? '';
  let bodyValue: unknown = body;
  if ((step.body_type ?? 'none') === 'json' && body.trim()) {
    try { bodyValue = JSON.parse(body); } catch { bodyValue = body; }
  }
  const assertionRows = assertions.map((a) => {
    const row: Record<string, unknown> = { operator: a.operator || 'equals' };
    if (a.kind) row.kind = a.kind;
    if (a.path) row.path = a.path;
    if (a.value !== undefined && a.value !== null && String(a.value) !== '') row.value = a.value;
    if (a.expression) row.expression = a.expression;
    return row;
  });
  return {
    ...(step.type !== 'request' ? { type: step.type } : {}),
    ...(step.enabled === false ? { enabled: false } : {}),
    ...(step.on_error === 'continue' ? { on_error: 'continue' } : {}),
    ...(step.name.trim() ? { name: step.name.trim() } : {}),
    method: step.method ?? 'GET',
    url: step.url ?? '',
    ...(step.definition_id ? { definition_id: step.definition_id } : {}),
    headers: headers.filter((h) => h.key.trim()).map((h) => ({ key: h.key, value: h.value, enabled: h.enabled })),
    ...((step.body_type ?? 'none') === 'none' ? {} : { body_type: step.body_type, body: bodyValue }),
    ...(assertionRows.length ? { assertions: assertionRows } : {}),
    ...(extracts.filter((e) => e.key.trim()).length
      ? { extracts: extracts.filter((e) => e.key.trim()).map((e) => ({ key: e.key, path: e.path })) }
      : {}),
  };
}

/** 编辑器行对象 → source（引擎消费的 {steps:[...]}）；控制器节点原样保留。 */
export function stringifyApiFlowSource(steps: ApiFlowStep[]): string {
  const payload = {
    steps: steps.map((step) => {
      if (step.type === 'condition') {
        return {
          type: 'condition',
          ...(step.name.trim() ? { name: step.name.trim() } : {}),
          ...(stringifyFlowCondition(step.condition) ? { condition: stringifyFlowCondition(step.condition) } : {}),
          children: (step.children || []).map(stringifyStepNode),
        };
      }
      if (step.type === 'loop') {
        const loop = step.loop || { mode: 'count' as const };
        return {
          type: 'loop',
          ...(step.name.trim() ? { name: step.name.trim() } : {}),
          loop: {
            mode: loop.mode,
            ...(loop.max_count !== undefined ? { max_count: loop.max_count } : {}),
            ...(loop.mode === 'count' ? { count: Number(loop.count ?? 1) } : {}),
            ...(loop.mode === 'forEach' ? { list_var: loop.list_var || 'list', item_var: loop.item_var || 'item' } : {}),
            ...(loop.mode === 'while' && stringifyFlowCondition(loop.condition) ? { condition: stringifyFlowCondition(loop.condition) } : {}),
          },
          children: (step.children || []).map(stringifyStepNode),
        };
      }
      if (step.type === 'wait') {
        return {
          type: 'wait',
          ...(step.name.trim() ? { name: step.name.trim() } : {}),
          ms: Math.min(Math.max(Number(step.ms ?? 500), 0), 60000),
        };
      }
      return stringifyStepNode(step);
    }),
  };
  return JSON.stringify(payload, null, 2);
}

