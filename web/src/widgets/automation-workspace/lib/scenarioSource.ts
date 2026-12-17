/** 自动化场景列表/版本/模板与 steps source 互转（页面与编辑器共用的事实源）。 */
import type { ScenarioStep } from '../../../features/automation-scenario';

export type ScenarioFormat = 'steps' | 'script' | 'api';
export type ScenarioListItem = {
  id: number; name: string; description: string; format: ScenarioFormat; status: string;
  revision_no: number; updated_at: string; owner_name: string | null;
  case_count: number; last_result: string | null;
};
export type RevisionRow = { id: number; version_no: number; checksum: string; created_at: string; author_name: string | null };
export type LinkedCase = { case_id: number; title: string; priority: string; status: string; created_at: string };
export type RunOutcome = { result: string; log: string; artifacts: { stored_name?: string; name?: string; kind?: string }[]; duration_ms: number };

export const FORMAT_LABEL: Record<ScenarioFormat, string> = { steps: '步骤编排', script: 'Playwright 脚本', api: '接口流程' };
export const FORMAT_TAG_COLOR: Record<ScenarioFormat, string> = { steps: 'geekblue', script: 'purple', api: 'cyan' };

export const STEPS_TEMPLATE: ScenarioStep[] = [
  { action: 'goto', value: '{{BASE_URL}}/', note: '打开首页' },
  { action: 'assert_title', value: '', note: '' },
];
export const SCRIPT_TEMPLATE = `export default async function (page, { variables, timeout_ms, expect }) {
  await page.goto(variables.BASE_URL, { waitUntil: 'domcontentloaded', timeout: timeout_ms });
}`;
export const API_TEMPLATE = JSON.stringify({
  steps: [{ name: '示例请求', method: 'GET', url: '{{BASE_URL}}/api/health', headers: [], body: '', body_type: 'none', assertions: [] }],
}, null, 2);

/** steps 格式的 source 与编辑器行对象互转（source 是美化 JSON 数组）。 */
export function parseStepsSource(source: string): ScenarioStep[] {
  try {
    const parsed = JSON.parse(source);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((step: Record<string, unknown>) => ({
      action: String(step.action || 'click'),
      selector: step.selector === undefined || step.selector === null ? undefined : String(step.selector),
      value: step.value === undefined || step.value === null ? undefined : String(step.value),
      // 兼容迁移场景的 description：note 缺失时回退，避免保存时把原说明覆盖为空
      note: step.note === undefined || step.note === null ? String(step.description ?? '') : String(step.note),
    }));
  } catch {
    return [];
  }
}

export function stringifyStepsSource(steps: ScenarioStep[]): string {
  return JSON.stringify(steps, null, 2);
}
