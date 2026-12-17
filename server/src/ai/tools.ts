import { queryCasesTool, getCaseDetailTool, queryExecRecordsTool, getRoundSummaryTool, listVersionsRoundsTool, queryDefectsTool, getProjectContextTool, getDefectDetailTool, queryReportsTool, getReportTool, listRequirementPointsTool } from './queryToolsCore.js';
import { listIterationsTool, listDevTasksTool, listDefectTemplatesTool, getDefectWatchersTool, findDuplicateDefectsTool, findDuplicateCasesTool, listNotificationsTool, diffVersionCasesTool, queryApiCasesTool, queryAutomationScenariosTool, listTestPointsTool, listRequirementPointCommentsTool, readToolResultTool, getCaseCommentsTool, getProjectStatsTool } from './queryToolsExtended.js';
export { getShellTools, runBackgroundCommand, shellDisabledMsg, shellToolsEnabled } from './shellTools.js';


/**
 * Agent 工具系统：Tool 接口 + 内置业务工具注册表
 * 内置工具让 AI 助手具备查询用例库/执行记录的能力（"工具即能力"）
 * 本地命令/脚本执行工具参考 c-code BashTool / PowerShellTool，需在设置中显式开启
 */
import type { AgentTool, JsonObject, JsonSchema } from './types.js';

/* ---------- 轻量 JSON Schema 校验（type / required / enum / properties） ---------- */

export class ToolInputError extends Error {}

export function validateInput(schema: JsonSchema, input: JsonObject): void {
  if (!schema || typeof schema !== 'object') return;
  const required = schema.required || [];
  for (const key of required) {
    if (input[key] === undefined || input[key] === null) {
      throw new ToolInputError(`缺少必填参数: ${key}`);
    }
  }
  const props = schema.properties || {};
  for (const [key, prop] of Object.entries(props)) {
    const v = input[key];
    if (v === undefined || v === null) continue;
    switch (prop.type) {
      case 'string':
        if (typeof v !== 'string') throw new ToolInputError(`参数 ${key} 应为字符串`);
        break;
      case 'number':
      case 'integer':
        if (typeof v !== 'number' || (prop.type === 'integer' && !Number.isInteger(v))) {
          throw new ToolInputError(`参数 ${key} 应为 ${prop.type}`);
        }
        break;
      case 'boolean':
        if (typeof v !== 'boolean') throw new ToolInputError(`参数 ${key} 应为布尔值`);
        break;
      case 'array':
        if (!Array.isArray(v)) throw new ToolInputError(`参数 ${key} 应为数组`);
        break;
      case 'object':
        if (typeof v !== 'object' || Array.isArray(v)) throw new ToolInputError(`参数 ${key} 应为对象`);
        break;
    }
    if (prop.enum && !prop.enum.some((allowed) => Object.is(allowed, v))) {
      throw new ToolInputError(`参数 ${key} 取值非法，可选: ${prop.enum.join(' | ')}`);
    }
  }
}

/** 内置工具注册表 */
export function getBuiltinTools(): AgentTool[] {
  return [
    queryCasesTool, getCaseDetailTool, getCaseCommentsTool, findDuplicateCasesTool,
    queryExecRecordsTool, getRoundSummaryTool, listVersionsRoundsTool, diffVersionCasesTool,
    queryDefectsTool, getDefectDetailTool, getDefectWatchersTool, findDuplicateDefectsTool, listDefectTemplatesTool,
    queryReportsTool, getReportTool,
    getProjectContextTool, getProjectStatsTool,
    listRequirementPointsTool, listRequirementPointCommentsTool, listTestPointsTool,
    listIterationsTool, listDevTasksTool, listNotificationsTool,
    queryApiCasesTool, queryAutomationScenariosTool,
    readToolResultTool,
  ];
}

/** 工具查找（含别名），参考 c-code findToolByName */
export function findTool(tools: AgentTool[], name: string): AgentTool | undefined {
  return tools.find((t) => t.name === name);
}

/* ---------- 本地命令 / 脚本执行工具（参考 c-code BashTool / PowerShellTool） ---------- */
/**
 * 安全模型：
 * - 默认关闭，需在「设置 → AI 配置」中显式开启（ai.allow_shell）
 * - 命令在运行本服务的本地机器上、以服务进程权限执行，仅限受信任环境使用
 * - 工作目录固定为 server/data/workspace，输出截断，超时强制终止进程树
 * - 每次执行写入审计日志（action: ai_shell_command / ai_shell_script）
 */
