/** AI 能力：按业务场景生成整链 E2E 用例，或按步骤生成点级用例（两者口径分离）。 */
import { generateCases } from '../agent.js';
import { findExistingCasesForPoints } from '../../modules/cases/public.js';
import { queryCasePage } from '../../modules/cases/index.js';

import { E2eCaseValidationError } from '../scenarioE2eCase.js';
import {
  generateE2eCaseForScenario,
  loadScenarioE2eInput,
  scenarioKindLabel,
  type ScenarioE2eInput,
} from '../scenarioE2eGeneration.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';
import { findScenarioProjectId } from '../../modules/ai/index.js';

type ScenarioMode = 'e2e' | 'point';

async function runE2e(ctx: ResolvedCapabilityContext, input: ScenarioE2eInput): Promise<CapabilityResult> {
  const { scenario } = input;
  if (ctx.payload.force !== true) {
    const existing = (await queryCasePage({ scenario_ids: [Number(scenario.id)] }, ctx.projectId, 1, 100_000, ctx.database))
      .rows.map((row: any) => ({
        id: Number(row.id),
        title: String(row.title),
        priority: row.priority ?? null,
        status: row.status ?? null,
      }));
    if (existing.length) {
      return {
        data: {
          precheck: {
            mode: 'e2e',
            scenario: { id: scenario.id, name: scenario.name },
            cases: existing,
            total_cases: existing.length,
          },
        },
      };
    }
  }
  try {
    const generated = await generateE2eCaseForScenario({
      database: ctx.database,
      projectId: ctx.projectId,
      input,
      signal: ctx.signal,
    });
    return { data: { cases: [generated] } };
  } catch (error) {
    if (error instanceof E2eCaseValidationError) throw new CapabilityError(422, error.code, error.message);
    throw error;
  }
}

async function runPointCases(ctx: ResolvedCapabilityContext, input: ScenarioE2eInput): Promise<CapabilityResult> {
  const { scenario } = input;
  const linkedItems = input.items.filter((item) => Number(item.requirement_point_id) > 0);
  if (!linkedItems.length) {
    throw new CapabilityError(400, 'no_linked_points', '场景还没有挂载需求点，请先串联需求点再生成用例');
  }
  const pointIds = linkedItems.map((item) => Number(item.requirement_point_id));
  if (ctx.payload.force !== true) {
    const existing = await findExistingCasesForPoints(ctx.projectId, pointIds);
    if (existing.length) {
      return {
        data: {
          precheck: {
            mode: 'point',
            points: existing,
            total_cases: existing.reduce((sum, item) => sum + item.cases.length, 0),
          },
        },
      };
    }
  }
  const kindLabel = scenarioKindLabel(scenario.kind);
  const chain = linkedItems.map((item, index) => `${index + 1}. ${item.point_title || item.label}`).join('\n');
  const testPoints = linkedItems.map((item, index) => ({
    point: item.point_title || item.label,
    category: '场景',
    detail: `业务场景「${scenario.name}」（${kindLabel}）第 ${index + 1} 步；完整链路：${chain}`,
    requirement_point: item.point_title || undefined,
  }));
  const cases = await generateCases(ctx.projectId, testPoints, {
    count: linkedItems.length,
    pointIds,
    context: `业务场景「${scenario.name}」（${kindLabel}）步骤链：\n${chain}${scenario.description ? `\n场景说明：${scenario.description}` : ''}`,
  });
  return { data: { cases: cases.map((item) => ({ ...item, case_kind: 'point' as const })) } };
}

async function runScenarioCaseGeneration(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const scenarioId = Number(ctx.payload.scenario_id);
  const input = await loadScenarioE2eInput(ctx.database, ctx.projectId, scenarioId);
  if (!input) throw new CapabilityError(404, 'scenario_not_found', '业务场景不存在');
  const mode: ScenarioMode = ctx.payload.mode === 'point' ? 'point' : 'e2e';
  if (mode === 'point') return runPointCases(ctx, input);
  if (!input.points.length) {
    throw new CapabilityError(400, 'no_linked_points', '场景还没有挂载需求点，请先串联需求点再生成 E2E 用例');
  }
  return runE2e(ctx, input);
}

export const scenarioCaseGenerationCapability: AiCapabilityDefinition = {
  id: 'scenario-case-generation',
  label: '业务场景 AI 生成用例',
  description: '默认生成一条串起场景全链路的 E2E 用例；也可按步骤生成点级用例补点覆盖。',
  inputSchema: {
    type: 'object',
    properties: {
      scenario_id: { type: 'integer', description: '业务场景 ID' },
      project_id: { type: 'integer', description: '项目 ID（可选，用于校验）' },
      mode: { type: 'string', enum: ['e2e', 'point'], description: 'e2e=整链一条用例（默认）；point=按步骤逐点生成' },
      force: { type: 'boolean', description: '跳过已有用例预检' },
    },
    required: ['scenario_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findScenarioProjectId(Number(input.scenario_id), database);
    if (!row) throw new CapabilityError(404, 'scenario_not_found', '业务场景不存在');
    return Number(row.project_id) || null;
  },
  run: runScenarioCaseGeneration,
  timeoutMs: 300_000,
  auditAction: 'ai_generate_scenario_cases',
};
