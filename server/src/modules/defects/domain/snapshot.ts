/**
 * 缺陷快照（defects.snapshot）的服务端组装函数。
 *
 * 网页端建单时由前端 createDefectPayload 组装快照；但 MCP create_defect、
 * AI Agent create_defect 等服务端调用方没有前端，曾只传基础字段导致详情页
 * 「前置条件/复现步骤/预期结果/实际结果/备注」全部「未填写」。此处提供与
 * 前端 evidenceSnapshot / defectImport defectSnapshot 同一份字段契约的
 * 服务端组装，供所有非浏览器入口共用，避免各入口各拼一份。
 *
 * 入参来自外部调用方（REST body / MCP / AI 工具 JSON），一律按 unknown 接收后在函数内收敛类型。
 */
export interface DefectSnapshotInput {
  precondition?: unknown;
  test_data?: unknown;
  steps?: unknown;
  expected?: unknown;
  actual?: unknown;
  remark?: unknown;
  os?: unknown;
  browser?: unknown;
  device?: unknown;
  build_version?: unknown;
  module_id?: unknown;
  root_cause?: unknown;
  fix_note?: unknown;
  verification_result?: unknown;
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

/** 步骤统一为去空行字符串数组（与前端 split(/\r?\n/) 口径一致；已是数组的调用方逐项收敛）。 */
function stepList(steps: unknown): string[] {
  if (Array.isArray(steps)) return steps.map((step) => text(step).trim()).filter(Boolean);
  return text(steps).split(/\r?\n/).map((step) => step.trim()).filter(Boolean);
}

/** 服务端调用方（MCP / AI Agent）的缺陷快照组装：字段结构与网页表单完全一致，未传字段收敛为空值。 */
export function buildDefectSnapshot(input: DefectSnapshotInput): Record<string, unknown> {
  return {
    precondition: text(input.precondition),
    test_data: text(input.test_data),
    steps: stepList(input.steps),
    expected: text(input.expected),
    actual: text(input.actual),
    remark: text(input.remark),
    environment: {
      os: text(input.os),
      browser: text(input.browser),
      device: text(input.device),
      build_version: text(input.build_version),
    },
    module_id: input.module_id ? Number(input.module_id) : null,
    root_cause: text(input.root_cause),
    fix_note: text(input.fix_note),
    verification_result: text(input.verification_result),
  };
}
