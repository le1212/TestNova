/** 场景 E2E 生成共享实现：单条生成与批量任务共用同一套事实加载、提示词与校验。 */
import { jsonCompletion } from './client.js';
import { skillContext } from './skills.js';
import { SCENARIO_KIND_LABELS } from '../modules/requirements/index.js';
import { findScenarioE2eSourceAsync, listScenarioE2eItemsAsync } from '../modules/requirements/public.js';
import type { AsyncQueryable } from '../db/async.js';
import { buildE2eCaseFromModel, E2eCaseValidationError } from './scenarioE2eCase.js';
import type { GeneratedCase } from './caseDesign.js';

export interface ScenarioE2eSource {
  id: number;
  name: string;
  kind: string;
  description: string;
}

export interface ScenarioE2eItem {
  requirement_point_id: number | null;
  label: string;
  point_title: string | null;
  point_description: string | null;
  point_priority: string | null;
}

export interface ScenarioE2ePoint {
  id: number;
  title: string;
  description: string;
  priority: string | null;
}

export interface ScenarioE2eInput {
  scenario: ScenarioE2eSource;
  items: ScenarioE2eItem[];
  points: ScenarioE2ePoint[];
}

export const SCENARIO_E2E_PROMPT_VERSION = 'scenario-e2e-v1';
const POINT_DESCRIPTION_LIMIT = 1_200;
const POINT_CONTEXT_BUDGET = 6_000;

export function scenarioKindLabel(kind: string): string {
  return SCENARIO_KIND_LABELS[kind] || '主流程';
}

/** 去重需求点按首次出现顺序：E2E 用例的步骤顺序必须与这条链一致。 */
function distinctLinkedPoints(items: ScenarioE2eItem[]): ScenarioE2ePoint[] {
  const points: ScenarioE2ePoint[] = [];
  const seen = new Set<number>();
  for (const item of items) {
    const pointId = Number(item.requirement_point_id);
    if (!Number.isInteger(pointId) || pointId <= 0 || seen.has(pointId)) continue;
    seen.add(pointId);
    points.push({
      id: pointId,
      title: item.point_title || item.label || `需求点 #${pointId}`,
      description: String(item.point_description || ''),
      priority: item.point_priority,
    });
  }
  return points;
}

/** 读取场景、步骤链与去重需求点；场景不存在或不属于该项目时返回 null。 */
export async function loadScenarioE2eInput(database: AsyncQueryable, projectId: number, scenarioId: number): Promise<ScenarioE2eInput | null> {
  const scenario = await findScenarioE2eSourceAsync(projectId, scenarioId, database);
  if (!scenario) return null;
  const items = await listScenarioE2eItemsAsync(scenarioId, database);
  return { scenario, items, points: distinctLinkedPoints(items) };
}

function chainText(items: ScenarioE2eItem[]): string {
  return items
    .map((item, index) => {
      const pointId = Number(item.requirement_point_id);
      const title = item.point_title || item.label || '未命名步骤';
      return Number.isInteger(pointId) && pointId > 0
        ? `${index + 1}. ${title}（需求点#${pointId}）`
        : `${index + 1}. ${title}（自由步骤）`;
    })
    .join('\n');
}

function pointFacts(points: ScenarioE2ePoint[]): string {
  const facts = points.map((point) => {
    const description = point.description.length > POINT_DESCRIPTION_LIMIT
      ? `${point.description.slice(0, POINT_DESCRIPTION_LIMIT)}…`
      : point.description;
    return `需求点#${point.id} ${point.title}${point.priority ? `[${point.priority}]` : ''}\n${description || '（需求点无正文描述）'}`;
  });
  const text = facts.join('\n\n');
  return text.length > POINT_CONTEXT_BUDGET ? `${text.slice(0, POINT_CONTEXT_BUDGET)}…` : text;
}

/** 单场景生成：结构校验不通过时自动修正重试一次；最终仍不合格抛 E2eCaseValidationError。 */
export async function generateE2eCaseForScenario(args: {
  database: AsyncQueryable;
  projectId: number;
  input: ScenarioE2eInput;
  signal?: AbortSignal;
}): Promise<GeneratedCase> {
  const { scenario, items, points } = args.input;
  const kindLabel = scenarioKindLabel(scenario.kind);
  const system =
    (await skillContext(args.projectId, `生成业务场景E2E用例 ${scenario.name}`)) +
    `\n你是资深测试架构师。请为一个业务场景设计 1 条端到端（E2E）测试用例，验证整条业务链路，而不是把每个步骤拆成独立用例。
硬性要求：
- 只输出 1 条用例，必须按步骤链顺序覆盖所有关联需求点；自由步骤也要体现在流程中。
- title 必须写成可执行的验证标题：「业务动作/链路 + 验证点」，至少 12 个字，能看出这条用例验证了什么；禁止直接抄场景名，禁止只写「场景名-主流程」。
- steps 中每一步的 point_index 填步骤链序号（1 到 N），每个需求点至少出现一次。
- 前一步产生的数据、选择或状态，必须在后续步骤中被使用或校验；覆盖跨页数据传递、状态流转与接口契约。
- 每一步的 expected 只写该步骤的可观察结果，不要写步骤编号或「步骤N预期」标题，系统会按步骤自动分组；一个步骤有多条断言时用「；」连接或分行。
- 预期结果必须可观察、可判定，禁止“显示正常”“功能可用”这类空泛结论。
- 登录/协议拦截时机必须与需求点正文一致：不得把入口级登录/协议拦截与选择商品后的拦截混写；需求点明确堂食/预定点单入口不拦截时，入口步骤不得写登录/协议弹窗，选择商品步骤才写拦截。
- 只使用给定的需求事实，不编造字段、文案、数值；信息不足时不要生成该分支。
- 前置条件逐条编号；无特殊前置时写“无特殊前置，从<入口>开始”。
输出 JSON：
{"case":{"title":"下单全链路-首页选品并提交订单后进入待收货","precondition":"1. ...\\n2. ...","priority":"P0|P1|P2|P3","type":"功能","steps":[{"point_index":1,"action":"...","expected":"..."}],"tags":["E2E"]}}`;
  const prompt = `【业务场景】${scenario.name}（${kindLabel}）${scenario.description ? `\n场景说明：${scenario.description}` : ''}

【步骤链】
${chainText(items)}

【需求点事实】
${pointFacts(points)}

请输出这条场景的 1 条 E2E 用例。`;

  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await jsonCompletion(attempt === 0 ? prompt : `${prompt}\n\n上一次输出不满足要求：${lastError}。请修正后重新输出完整 JSON。`, {
      system,
      max_tokens: 4_000,
      timeoutMs: 180_000,
      signal: args.signal,
      expectedKeys: ['case'],
    });
    try {
      return buildE2eCaseFromModel(scenario, items, points, result, kindLabel);
    } catch (error) {
      if (!(error instanceof E2eCaseValidationError)) throw error;
      if (attempt === 1) throw error;
      lastError = error.message;
    }
  }
  throw new E2eCaseValidationError('e2e_case_invalid', lastError || 'E2E 用例生成失败');
}
