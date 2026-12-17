/** 提取类后台任务的统一取消动作：三个能力（用例生成/场景提取/测试点提取）共用同一语义。 */
import { CapabilityError } from './runner.js';
import type { CapabilityResult, ResolvedCapabilityContext } from './types.js';

export async function cancelCapabilityJob(
  ctx: ResolvedCapabilityContext,
  taskRow: (id: number) => Promise<any>,
  assertCanManage: (row: any, ctx: ResolvedCapabilityContext) => void,
  cancelExtractionTask: (id: number) => Promise<boolean>,
): Promise<CapabilityResult> {
  const row = await taskRow(Number(ctx.payload.task_id));
  assertCanManage(row, ctx);
  if (!(await cancelExtractionTask(row.id))) throw new CapabilityError(409, 'not_running', '任务不在运行中');
  return { data: { ok: true } };
}
