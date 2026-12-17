/** 场景 E2E 用例的结构校验：纯函数，便于单测；模型输出不合法时拒绝，不把局部用例伪装成 E2E。 */
import { formatExpectedBySteps } from './caseExpectation.js';
import type { GeneratedCase } from './caseDesign.js';

export interface ScenarioE2eSource {
  id: number;
  name: string;
  kind: string;
}

export interface ScenarioE2eItem {
  requirement_point_id: number | null;
}

export interface LinkedScenarioPoint {
  id: number;
  title: string;
}

export class E2eCaseValidationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'E2eCaseValidationError';
  }
}

const E2E_PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3']);
const E2E_TYPES = new Set(['功能', '接口', '性能', '兼容', '安全']);
/** 与提示词保持一致：低于 12 字通常只是场景名或流程名的复述。 */
const MIN_E2E_TITLE_LENGTH = 12;

/**
 * 校验并落成 E2E 候选：
 * - 每个关联需求点至少出现一次；
 * - 首次出现顺序必须与场景链一致；
 * - 步骤非空、每步预期按步骤分组输出；
 * - 空步骤/非法 point_index 一律拒绝。
 */
export function buildE2eCaseFromModel(
  scenario: ScenarioE2eSource,
  items: ScenarioE2eItem[],
  points: LinkedScenarioPoint[],
  raw: any,
  kindLabel: string
): GeneratedCase {
  // 兼容外层包装漂移：case 是约定键，testCases/用例 是实测漂移，数组取首条（约定只输出 1 条）。
  const draft = raw?.case ?? raw?.testCase ?? raw?.用例 ?? (Array.isArray(raw) ? raw[0] : raw);
  if (!draft || typeof draft !== 'object') {
    throw new E2eCaseValidationError('e2e_case_invalid', '模型没有返回用例对象');
  }
  const title = String(draft.title || '').trim();
  if (!title) throw new E2eCaseValidationError('e2e_case_invalid', 'E2E 用例缺少标题');
  const scenarioName = scenario.name.trim();
  const trivialTitles = new Set([
    scenarioName,
    `${scenarioName}-${kindLabel}`,
    `${scenarioName}（${kindLabel}）`,
    `${scenarioName}-${scenario.kind}`,
    `${scenarioName}（${scenario.kind}）`,
  ]);
  if (title.length < MIN_E2E_TITLE_LENGTH || trivialTitles.has(title)) {
    throw new E2eCaseValidationError(
      'e2e_title_invalid',
      'E2E 用例标题不能直接抄场景名或过短，请写成「业务动作/链路-验证点」'
    );
  }
  const precondition = String(draft.precondition || '').trim();
  if (!precondition) throw new E2eCaseValidationError('e2e_case_invalid', 'E2E 用例缺少前置条件');
  const rawSteps = Array.isArray(draft.steps) ? draft.steps : [];
  if (!rawSteps.length) throw new E2eCaseValidationError('e2e_case_invalid', 'E2E 用例没有步骤');

  const actions: string[] = [];
  const expectedByStep: string[] = [];
  const covered = new Set<number>();
  const firstSeenOrder: number[] = [];
  let missingExpected = false;
  for (const rawStep of rawSteps) {
    const action = String(rawStep?.action || rawStep?.step || '').trim();
    if (!action) throw new E2eCaseValidationError('e2e_case_invalid', 'E2E 用例存在空步骤');
    const pointIndex = Number(rawStep?.point_index);
    if (!Number.isInteger(pointIndex) || pointIndex < 1 || pointIndex > items.length) {
      throw new E2eCaseValidationError('e2e_case_invalid', `步骤「${action.slice(0, 24)}」缺少有效的 point_index`);
    }
    const pointId = Number(items[pointIndex - 1]?.requirement_point_id);
    if (Number.isInteger(pointId) && pointId > 0) {
      covered.add(pointId);
      if (!firstSeenOrder.includes(pointId)) firstSeenOrder.push(pointId);
    }
    const expected = String(rawStep?.expected || '').trim();
    expectedByStep.push(expected);
    if (!expected && Number.isInteger(pointId) && pointId > 0) missingExpected = true;
    actions.push(action);
  }

  const missingPoints = points.filter((point) => !covered.has(point.id));
  if (missingPoints.length) {
    throw new E2eCaseValidationError(
      'e2e_case_incomplete',
      `E2E 用例未覆盖需求点：${missingPoints.map((point) => point.title).join('、')}`
    );
  }
  const expectedOrder = points.map((point) => point.id);
  const orderMismatch = firstSeenOrder.some((pointId, index) => pointId !== expectedOrder[index]);
  if (orderMismatch || firstSeenOrder.length !== expectedOrder.length) {
    throw new E2eCaseValidationError('e2e_case_order_invalid', 'E2E 用例的步骤顺序与场景链不一致');
  }
  if (!expectedByStep.some(Boolean)) {
    throw new E2eCaseValidationError('e2e_case_invalid', 'E2E 用例没有可观察的预期结果');
  }

  const priority = E2E_PRIORITIES.has(String(draft.priority)) ? String(draft.priority) : scenario.kind === 'main' ? 'P0' : 'P1';
  const type = E2E_TYPES.has(String(draft.type)) ? String(draft.type) : '功能';
  const tags = [...new Set([
    'E2E',
    kindLabel,
    'AI生成',
    ...(Array.isArray(draft.tags) ? draft.tags.map((tag: unknown) => String(tag).trim()).filter(Boolean) : []),
  ])];
  return {
    title,
    precondition,
    steps: actions,
    expected: formatExpectedBySteps(expectedByStep),
    priority: priority as GeneratedCase['priority'],
    type,
    tags,
    requirement_point_id: points[0].id,
    scenario_id: scenario.id,
    scenario_name: scenario.name,
    scenario_point_count: points.length,
    scenario_covered_point_count: covered.size,
    case_kind: 'e2e',
    quality_issues: missingExpected ? ['部分步骤缺少可观察的预期结果'] : undefined,
  };
}
