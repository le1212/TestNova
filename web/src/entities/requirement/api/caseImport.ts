/** 生成用例导入的客户端辅助：模块自动归属口径的类型与结果文案。 */

/** 服务端 /cases/import-ai 返回的模块归属统计（按生效的推导层计数） */
export interface ModuleAssignStats {
  /** 调用方显式指定模块（如 AI 面板用户选择） */
  explicit: number;
  /** 同需求点已有关联用例的多数模块（延续人工归类） */
  sibling: number;
  /** AI 受控提名：生成时从项目模块清单提名，导入时服务端校验归属 */
  ai: number;
  /** 端名对齐：继承的端命中同名一级模块 */
  endpoint: number;
  /** 所有推导层都未命中，落未分类 */
  unclassified: number;
}

/** 涉及端归属统计：ai = AI 提名生效；inherited = 参数端/点级端继承；none = 全空未指定 */
export interface EndpointAssignStats {
  ai: number;
  inherited: number;
  none: number;
}

/** 把模块归属统计拼成 toast 尾注；旧响应无统计或全部显式指定时返回空串。 */
export function moduleAssignNote(stats?: ModuleAssignStats): string {
  if (!stats) return '';
  const auto = stats.sibling + stats.ai + stats.endpoint;
  if (auto + stats.unclassified === 0) return '';
  const parts = [];
  if (stats.sibling > 0) parts.push(`沿用同点 ${stats.sibling} 条`);
  if (stats.ai > 0) parts.push(`AI 提名 ${stats.ai} 条`);
  if (stats.endpoint > 0) parts.push(`端名对齐 ${stats.endpoint} 条`);
  if (stats.unclassified > 0) parts.push(`未分类 ${stats.unclassified} 条`);
  return `；模块：${parts.join('，')}`;
}

/** 把涉及端归属统计拼成 toast 尾注；全空（0 条导入等）时返回空串。 */
export function endpointAssignNote(stats?: EndpointAssignStats): string {
  if (!stats || stats.ai + stats.inherited + stats.none === 0) return '';
  const parts = [];
  if (stats.ai > 0) parts.push(`AI 提名 ${stats.ai} 条`);
  if (stats.inherited > 0) parts.push(`继承 ${stats.inherited} 条`);
  if (stats.none > 0) parts.push(`未指定 ${stats.none} 条`);
  return `；涉及端：${parts.join('，')}`;
}
