/** AI 对话辅助：页面上下文提示块、客户端消息整形。 */
import { buildModuleCatalog } from './aiModuleCatalog.js';
import type { ChatMessage } from '../../../ai/types.js';

/** 页面上下文 → 系统提示块：让 Agent 感知当前页面内容，并遵守该页面的写入口约定（预览回填优先于直接写库）。 */
export async function buildPageContextBlock(projectId: number, context: any): Promise<string | undefined> {
  if (!context || typeof context !== 'object') return undefined;
  const pageKey = String(context.page || '');
  const pageLabels: Record<string, string> = {
    case_new: '新建用例页',
    case_edit: `编辑用例页（用例 ID：${Number(context.case_id) || '未知'}）`,
    case_detail: `用例详情页（用例 ID：${Number(context.case_id) || '未知'}）`,
    case_execute: `用例执行页（执行轮次 ID：${Number(context.round_id) || '未知'}）`,
    cases: '用例库页',
    requirements: '需求管理页',
    collaboration: '研发协作页',
    api_test: '接口测试页',
    stats_reports: '统计报告页',
    defects: '缺陷管理页',
    quality_analytics: '质量分析页',
    automation: '自动化测试页',
    defect_new: '新建缺陷页',
    prototypes: '原型库页',
  };
  const lines: string[] = ['【当前页面上下文】'];
  if (pageLabels[pageKey]) lines.push(`- 页面：${pageLabels[pageKey]}`);
  else if (pageKey) lines.push(`- 页面：${pageKey}`);
  if (pageKey === 'prototypes') {
    if (Number(context.prototype_id) > 0) lines.push(`- 当前原型 ID：${Number(context.prototype_id)}`);
    if (Number(context.board_id) > 0) lines.push(`- 当前画板 ID：${Number(context.board_id)}`);
    if (Number(context.requirement_id) > 0) lines.push(`- 当前关联需求文档 ID：${Number(context.requirement_id)}`);
    lines.push('- 读原型先用 list_prototypes / get_prototype 定位；看画板内容用 analyze_prototype_boards；提取测试点用 extract_prototype_test_points（结果只是草稿）。');
  }
  if (context.form && typeof context.form === 'object') {
    const form = JSON.stringify(context.form);
    if (form && form !== '{}') lines.push(`- 表单当前值：${form}`);
  }
  if (typeof context.module_path === 'string' && context.module_path.trim()) {
    lines.push(`- 表单所属模块：${context.module_path.trim()}`);
  }
  if (typeof context.case_title === 'string' && context.case_title.trim()) {
    lines.push(`- 当前用例标题：${context.case_title.trim()}`);
  }
  const modulePaths = (await buildModuleCatalog(projectId)).map((item) => item.path);
  if (modulePaths.length) lines.push(`- 项目模块目录（建议 module_path 时优先从中选择，也可按需新建子路径）：${JSON.stringify(modulePaths)}`);
  if (pageKey === 'case_new' || pageKey === 'case_edit') {
    lines.push('- 写入口约定：设计/修改结果默认以单个 JSON 对象输出，由用户点击「应用到表单」回填当前页面；不要调用 create_test_cases 直接写库，除非用户明确要求保存到用例库。');
  }
  if (pageKey === 'defect_new') {
    lines.push('- 写入口约定：解析/修改结果默认以单个 JSON 对象输出，由用户点击「应用到表单」回填当前页面；不要调用 create_defect 直接写库，除非用户明确要求创建缺陷。');
  }
  if (pageKey === 'case_execute') {
    lines.push('- 执行中维护用例：改用例正文请调用 maintain_execution_case（round_id 用上方执行轮次 ID），它会同步本轮未执行快照；本轮已有执行记录时传 sync_round_snapshot=false 仅更新用例库，修改从下一轮生效。');
  }
  return lines.length > 1 ? lines.join('\n') : undefined;
}

/** 服务端完整消息 → 前端展示消息（过滤 system/meta，assistant 附带工具调用信息）。 */
export function normalizeChatMessagesForClient(messages: ChatMessage[]) {
  const byToolId = new Map<string, { is_error?: boolean; output: string }>();
  const out: any[] = [];
  for (const m of messages) {
    if (m.role === 'system' || m.isMeta) continue;
    if (m.role === 'tool') {
      if (m.tool_call_id) byToolId.set(m.tool_call_id, { is_error: m.is_error, output: m.content || '' });
      continue;
    }
    const item: any = { role: m.role, content: m.content || '' };
    // 图片只下发可展示的元信息，storage_key 留在服务端
    if (m.images?.length) {
      item.images = m.images.map((ref) => ({ id: ref.id, name: ref.name, size: ref.size, mime: ref.mime }));
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      item.toolCalls = m.tool_calls.map((c: any) => ({
        id: c.id,
        name: c.function?.name || '',
        input: (() => {
          try {
            return JSON.parse(c.function?.arguments || '{}');
          } catch {
            return {};
          }
        })(),
        ...(byToolId.get(c.id) || { is_error: false, output: '' }),
      }));
    }
    out.push(item);
  }
  return out;
}
