/** Agent 执行记录写工具。 */
import type { AgentTool, ToolContext, ToolResult } from './types.js';
import { fail } from './toolHelpers.js';
import { findCaseRowById } from '../modules/cases/index.js';
import { findRoundCaseRow } from '../modules/execution/index.js';
import { findRoundById } from '../modules/projects/index.js';
import { findVersionByIdSync } from '../modules/versions/index.js';
import { recordAgentExecution } from '../services/agentExecution.js';
import { logAudit } from '../modules/platform/public.js';
import { hasPermissionAsync } from '../rbac.js';

const EXEC_RESULTS = ['passed', 'failed', 'blocked', 'skipped'];

const recordExecutionTool: AgentTool = {
  name: 'record_execution',
  description: '为执行轮次中的用例写入执行结果（通过/失败/阻塞/跳过）。轮次必须处于执行中；失败必须填写实际表现，阻塞/跳过必须填写原因。',
  inputSchema: {
    type: 'object',
    properties: {
      round_id: { type: 'integer', description: '执行轮次 ID' },
      case_id: { type: 'integer', description: '用例 ID（必须在轮次范围内）' },
      result: { type: 'string', enum: EXEC_RESULTS },
      note: { type: 'string', description: '执行备注' },
      actual_result: { type: 'string', description: '失败时的实际表现' },
      reason: { type: 'string', description: '阻塞/跳过原因' },
      duration_ms: { type: 'integer', description: '执行耗时（毫秒），可省略' },
      defect_id: { type: 'integer', description: '关联缺陷 ID，可省略' },
    },
    required: ['round_id', 'case_id', 'result'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const roundId = Number(input.round_id);
    const caseId = Number(input.case_id);
    const result = String(input.result || '');
    if (!EXEC_RESULTS.includes(result)) return fail('执行结果非法');
    const round = await findRoundById(roundId);
    if (!round) return fail('执行轮次不存在');
    const version = await findVersionByIdSync(round.version_id);
    if (!version || !await hasPermissionAsync(ctx.userKey ?? 0, 'execution.write', version.project_id)) return fail('没有写入执行结果的权限');
    if (round.status !== 'running') return fail('轮次已关闭，不能再记录执行结果');
    const roundCase = await findRoundCaseRow(roundId, caseId);
    if (!roundCase) return fail('该用例不在当前执行轮次范围内');
    const caseRow = await findCaseRowById(caseId);
    if (!caseRow) return fail('用例不存在');
    const note = String(input.note || '');
    if (result === 'failed' && !String(input.actual_result || note).trim()) return fail('失败结果必须填写实际表现');
    if ((result === 'blocked' || result === 'skipped') && !String(input.reason || note).trim()) return fail(`${result === 'blocked' ? '阻塞' : '跳过'}结果必须填写原因`);
    const { recordId, versionNo } = await recordAgentExecution({
      roundId,
      caseId,
      versionId: round.version_id || null,
      caseRow,
      roundSnapshot: roundCase.snapshot,
      result,
      note,
      actualResult: String(input.actual_result || note || ''),
      reason: String(input.reason || ''),
      durationMs: Number(input.duration_ms || 0),
      defectId: input.defect_id ? Number(input.defect_id) : null,
      executor: ctx.userId || 'AI Agent',
      userKey: ctx.userKey ?? null,
    });
    logAudit(ctx.userId || 'ai-agent', 'ai_execution_record', `round:${roundId}`, `用例 ${caseId} 记录结果 ${result}`);
    return { success: true, data: { record_id: recordId, case_id: caseId, result, version_no: versionNo } };
  },
};

const executionRecordTools: AgentTool[] = [recordExecutionTool];

export default executionRecordTools;
