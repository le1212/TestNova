/**
 * MCP 工具 · 执行结果直写：实测结论直接落执行记录（与手动提交同源 recordExecution）。
 *
 * 与 propose_execution_backfill 的分工按「有没有实测」分流：只要真实跑过用例并拿到可核验结果
 * （命令输出/接口响应/截图/日志），一律走这里直写——执行记录追加式 + 乐观锁，重跑与改判天然支持。
 * 草稿只留给没有实际执行动作的纯推断判定（服务端对带实测证据的提议会直接拒绝）。
 * 两者共用 recordExecution 的校验与状态机，不复制第二套落库逻辑。
 */
import { asyncDb } from '../../db.js';
import type { JsonObject } from '../../ai/types.js';
import { ExecutionRecordError, findRoundById, recordExecution, resolveExecutionEndpoint } from '../../modules/execution/index.js';
import { findVersionProjectId } from '../../modules/versions/index.js';
import { registerMcpTool, WRITE_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import { guardProjectAccess, actorOf, toolJson } from '../shared.js';
import { McpToolError } from '../errors.js';
import { auditWrite } from './auditWrite.js';

const executionWriteTools: McpToolDefinition[] = [
  {
    name: 'record_execution',
    description: '直接写入一条执行结果（通过/失败/阻塞/跳过）并推进轮次状态。只要实际跑过用例并拿到可核验结果（命令输出/接口响应/截图/日志），必须用本工具，不要走 propose_execution_backfill 审核——执行记录支持重跑与改判，失败重跑即可。失败必须填写实际表现，阻塞/跳过必须填写原因；执行备注（note）会原样写入执行记录。仅在没有任何实际执行动作、纯凭推断时，才改用 propose_execution_backfill 交人工审核。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        round_id: { type: 'number', description: '轮次 ID' },
        case_id: { type: 'number', description: '用例 ID（必须在轮次范围内）' },
        endpoint_id: { type: 'number', description: '端 ID（不传 = 用例仅一个执行实例时自动采用；分端用例必须显式指定）' },
        result: { type: 'string', enum: ['passed', 'failed', 'blocked', 'skipped'], description: '执行结果' },
        note: { type: 'string', description: '执行备注（写入执行记录，支持 Markdown）' },
        actual_result: { type: 'string', description: '失败时的实际表现（失败必填，可回落到 note）' },
        reason: { type: 'string', description: '阻塞/跳过原因（阻塞/跳过必填，可回落到 note）' },
        duration_ms: { type: 'number', description: '执行耗时（毫秒，可选）' },
        defect_id: { type: 'number', description: '关联缺陷 ID（可选）' },
        defect_url: { type: 'string', description: '外部缺陷链接（可选）' },
        expected_version_no: { type: 'number', description: '乐观锁：当前执行版本号（可选，传入后并发修改会被拒绝）' },
      },
      required: ['round_id', 'case_id', 'result'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const roundId = Number(input.round_id);
      const caseId = Number(input.case_id);
      const round = await findRoundById(roundId, ctx.database);
      if (!round) throw new McpToolError('轮次不存在');
      const version = await findVersionProjectId(Number(round.version_id), ctx.database);
      await guardProjectAccess(ctx, version?.project_id as number, 'execution.write');
      // 执行实例解析与草稿工具共用：显式指定优先；仅一个实例时自动采用；多实例未指定/越界一律拒绝。
      const endpointId = await resolveExecutionEndpoint(
        ctx.database,
        roundId,
        caseId,
        input.endpoint_id === undefined || input.endpoint_id === null ? undefined : Number(input.endpoint_id),
      );
      if (endpointId === null) {
        throw new McpToolError('该端不在本用例的适用端范围内（分端用例请指定 endpoint_id）');
      }
      let outcome: Awaited<ReturnType<typeof recordExecution>>;
      try {
        outcome = await recordExecution(asyncDb, {
          round_id: roundId,
          case_id: caseId,
          endpoint_id: endpointId || null,
          result: String(input.result),
          ...(input.note !== undefined ? { note: String(input.note) } : {}),
          ...(input.actual_result !== undefined ? { actual_result: String(input.actual_result) } : {}),
          ...(input.reason !== undefined ? { reason: String(input.reason) } : {}),
          ...(input.duration_ms !== undefined ? { duration_ms: Number(input.duration_ms) } : {}),
          ...(input.defect_id !== undefined && input.defect_id !== null ? { defect_id: Number(input.defect_id) } : {}),
          ...(input.defect_url !== undefined ? { defect_url: String(input.defect_url) } : {}),
          ...(input.expected_version_no !== undefined ? { expected_version_no: Number(input.expected_version_no) } : {}),
        }, actorOf(ctx), { execution_mode: 'mcp' });
      } catch (error) {
        if (error instanceof ExecutionRecordError) {
          throw new McpToolError(String(error.payload.error || error.message));
        }
        throw error;
      }
      await auditWrite(ctx, 'mcp_execution_record', `round:${roundId}`, `MCP 写入执行结果：用例 ${caseId} → ${input.result}（记录 ${outcome.recordId}）`);
      return {
        content: [{
          type: 'text',
          text: toolJson({
            record_id: outcome.recordId,
            case_id: caseId,
            endpoint_id: endpointId,
            result: String(input.result),
            version_no: (outcome.state as any)?.version_no,
          }),
        }],
      };
    },
  },
];

for (const tool of executionWriteTools) registerMcpTool(tool);
