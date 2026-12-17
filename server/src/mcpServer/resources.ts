/**
 * MCP Resources：把需求/用例/报告等「文档型」数据挂成资源，客户端可主动发现与按需读取。
 *
 * 读实现全部复用既有工具 handler（callMcpTool 走同一套 schema 校验与项目守卫），
 * 不存在第二份查询口径。资源天然只读，不受只读授权（scope=read）限制。
 */
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { callMcpTool, listMcpServerTools, type McpToolContext } from './registry.js';

export interface McpResourceDescriptor {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceTemplateDescriptor {
  uriTemplate: string;
  name: string;
  description: string;
  mimeType: string;
}

/** 静态资源：可直接枚举的小集合。 */
export const mcpStaticResources: McpResourceDescriptor[] = [
  {
    uri: 'tcm://projects',
    name: '项目清单',
    description: '当前用户可见的全部项目（含成员角色），用于定位后续资源的 project_id。',
    mimeType: 'text/plain',
  },
];

/** 资源模板：按 ID 定位的大集合，客户端用模板展开成具体 URI。 */
export const mcpResourceTemplates: McpResourceTemplateDescriptor[] = [
  {
    uriTemplate: 'tcm://project/{project_id}/requirements',
    name: '需求文档清单',
    description: '项目的需求文档列表（含每份文档的需求点数量）。',
    mimeType: 'text/plain',
  },
  {
    uriTemplate: 'tcm://requirement/{requirement_id}',
    name: '需求详情',
    description: '需求文档内容与全部需求点（含覆盖标记）。',
    mimeType: 'text/plain',
  },
  {
    uriTemplate: 'tcm://case/{case_id}',
    name: '用例详情',
    description: '用例完整内容：前置、步骤、预期、涉及端、关联需求与最近执行历史。',
    mimeType: 'text/plain',
  },
  {
    uriTemplate: 'tcm://report/{report_id}',
    name: '测试报告',
    description: '测试报告全文。',
    mimeType: 'text/plain',
  },
];

/** URI → 目标工具与参数。未知形态返回 null。 */
function resolveUri(uri: string): { tool: string; args: Record<string, unknown> } | null {
  if (uri === 'tcm://projects') return { tool: 'list_projects', args: {} };
  let match = uri.match(/^tcm:\/\/project\/(\d+)\/requirements$/);
  if (match) return { tool: 'list_requirements', args: { project_id: Number(match[1]) } };
  match = uri.match(/^tcm:\/\/requirement\/(\d+)$/);
  if (match) return { tool: 'get_requirement', args: { requirement_id: Number(match[1]) } };
  match = uri.match(/^tcm:\/\/case\/(\d+)$/);
  if (match) return { tool: 'get_case', args: { case_id: Number(match[1]) } };
  match = uri.match(/^tcm:\/\/report\/(\d+)$/);
  if (match) return { tool: 'get_report', args: { report_id: Number(match[1]) } };
  return null;
}

/** 读取资源：复用工具 handler 取文本；错误转 MCP 协议错误（未知资源 vs 业务不存在分开报）。 */
export async function readMcpResource(uri: string, ctx: McpToolContext): Promise<{ uri: string; mimeType: string; text: string }> {
  const target = resolveUri(uri);
  if (!target) {
    throw new McpError(ErrorCode.InvalidParams, `未知资源地址：${uri}（支持 ${[...mcpStaticResources.map((r) => r.uri), ...mcpResourceTemplates.map((t) => t.uriTemplate)].join('、')}）`);
  }
  const definition = listMcpServerTools().find((item) => item.name === target.tool);
  if (!definition) {
    throw new McpError(ErrorCode.InternalError, `资源依赖的工具 ${target.tool} 未注册`);
  }
  const result = await callMcpTool(definition, target.args, ctx);
  const text = (result.content as Array<{ type: string; text?: string }> | undefined)?.map((item) => item.text || '').join('\n') || '';
  if (result.isError) {
    // SDK 1.30 的 ErrorCode 枚举未含 -32002 资源类错误码，资源级不存在按 InvalidParams 回报
    throw new McpError(ErrorCode.InvalidParams, text || '资源不存在或无权访问');
  }
  return { uri, mimeType: 'text/plain', text };
}
