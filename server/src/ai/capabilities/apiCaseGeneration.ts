/**
 * 接口定义 AI 生成用例能力（对标 MeterSphere 接口定义「AI 生成用例」）。
 * job 型能力：create（含预检二段式）/ read / cancel / consume / latest。
 * 任务生命周期在 services/apiCaseGenerationTasks.ts；本文件只做收参、守卫与结果整形。
 */
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, ResolvedCapabilityContext } from './types.js';
import { normalizeClientRequestId } from './requestId.js';
import {
  cancelApiCaseGenerationTask, consumeApiCaseGenerationTask, createApiCaseGenerationTask,
  getApiCaseGenerationTask, latestApiCaseGenerationTask, precheckExistingDefinitionCases,
} from '../../modules/apitest/index.js';
import { findExtractionTaskById } from '../../modules/tasks/index.js';

function userKey(ctx: ResolvedCapabilityContext): number | null {
  const id = Number(ctx.userKey);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function isAdmin(ctx: ResolvedCapabilityContext): boolean {
  return ctx.userRole === 'admin';
}

export const apiCaseGenerationCapability: AiCapabilityDefinition = {
  id: 'api-case-generation',
  label: '接口定义 AI 生成用例',
  description: '基于接口契约与响应契约后台生成接口用例，落库后自动进入定义的待同步链；支持预检、轮询、取消与导入。',
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'integer', description: '项目 ID' },
      definition_id: { type: 'integer', description: '接口定义 ID' },
      count: { type: 'integer', description: '目标用例数量' },
      style: { type: 'string', enum: ['简短', '详细'], description: '生成风格' },
      context: { type: 'string', description: '业务场景上下文' },
      template_id: { type: 'string', description: '用例生成模板 id（缺省用系统激活模板）' },
      force: { type: 'boolean', description: '跳过已有用例预检' },
      case_ids: { type: 'array', items: { type: 'integer' }, description: '导入时勾选的结果下标；缺省全部导入' },
      client_request_id: { type: 'string', description: '客户端幂等键' },
    },
    required: ['project_id', 'definition_id'],
  },
  resolveProjectId: async (input, database) => {
    if (input.task_id != null) {
      const row = await findExtractionTaskById(Number(input.task_id), database);
      if (!row || row.kind !== 'api_case_generation') throw new CapabilityError(404, 'task_not_found', '接口用例生成任务不存在');
      return Number(row.project_id) || null;
    }
    return Number(input.project_id);
  },
  job: {
    create: async (ctx) => {
      const definitionId = Number(ctx.payload.definition_id);
      if (!Number.isInteger(definitionId) || definitionId <= 0) throw new CapabilityError(400, 'invalid_input', '接口定义 ID 必填');
      const force = ctx.payload.force === true;
      // 预检二段式：该定义下已有用例时不落任务，前端确认后带 force 重发
      if (!force) {
        const existing = await precheckExistingDefinitionCases(ctx.projectId, definitionId);
        if (existing.count > 0) {
          return {
            data: {
              precheck: {
                definition_id: definitionId,
                existing_count: existing.count,
                existing_titles: existing.titles,
                message: `该接口定义下已有 ${existing.count} 条用例，继续生成将追加（同名自动加序号）。`,
              },
            },
          };
        }
      }
      const requestId = normalizeClientRequestId(ctx.payload.client_request_id);
      if (ctx.payload.client_request_id && !requestId) {
        throw new CapabilityError(400, 'invalid_request_id', '请求标识格式不正确，请刷新后重试');
      }
      const row = await createApiCaseGenerationTask({
        projectId: ctx.projectId,
        userId: userKey(ctx),
        definitionId,
        options: {
          count: Number(ctx.payload.count) || undefined,
          style: ctx.payload.style === '简短' ? '简短' : ctx.payload.style === '详细' ? '详细' : undefined,
          context: ctx.payload.context ? String(ctx.payload.context) : undefined,
          template_id: typeof ctx.payload.template_id === 'string' ? ctx.payload.template_id : undefined,
        },
        requestKey: requestId,
      });
      return {
        data: {
          task_id: row.id,
          status: row.status,
          definition_id: definitionId,
          message: '接口用例生成任务已启动，可轮询进度或稍后从通知进入。',
        },
      };
    },
    read: async (ctx) => {
      const row = await getApiCaseGenerationTask(Number(ctx.payload.task_id), userKey(ctx), isAdmin(ctx));
      let cases: Array<{ index: number; title: string; priority: string; steps: number; expected: string }> = [];
      if (row.status === 'succeeded') {
        try {
          const result = JSON.parse(row.result_json || '{}') as { cases?: Array<Record<string, unknown>> };
          cases = (result.cases || []).map((item, index) => ({
            index,
            title: String(item.title || ''),
            priority: String(item.priority || 'P2'),
            steps: Array.isArray(item.steps) ? item.steps.length : 0,
            expected: String(item.expected || ''),
          }));
        } catch { /* 结果损坏按空处理，导入侧会再报错 */ }
      }
      return {
        data: {
          task_id: row.id,
          status: row.status,
          error: row.error,
          consumed: Boolean(row.consumed_at),
          progress: JSON.parse(row.progress_json || '{}'),
          cases,
          definition_id: (() => {
            try { return (JSON.parse(row.scope_json || '{}') as { definition_id?: number }).definition_id ?? null; } catch { return null; }
          })(),
        },
      };
    },
    cancel: async (ctx) => {
      const row = await cancelApiCaseGenerationTask(Number(ctx.payload.task_id), userKey(ctx), isAdmin(ctx));
      return { data: { task_id: row.id, status: row.status } };
    },
    consume: async (ctx) => {
      const caseIds = Array.isArray(ctx.payload.case_ids) ? ctx.payload.case_ids.map(Number).filter((id) => Number.isInteger(id) && id >= 0) : null;
      const result = await consumeApiCaseGenerationTask(Number(ctx.payload.task_id), userKey(ctx), isAdmin(ctx), caseIds);
      return { data: { imported: result.imported, message: `已导入 ${result.imported} 条到接口用例列表（自动进入待同步链）。` } };
    },
    latest: async (ctx) => {
      const definitionId = ctx.payload.definition_id != null ? Number(ctx.payload.definition_id) : null;
      const row = await latestApiCaseGenerationTask(ctx.projectId, userKey(ctx), isAdmin(ctx), definitionId);
      if (!row) throw new CapabilityError(404, 'task_not_found', '暂无接口用例生成任务');
      return {
        data: {
          task_id: row.id,
          status: row.status,
          error: row.error,
          consumed: Boolean(row.consumed_at),
          definition_id: (() => {
            try { return (JSON.parse(row.scope_json || '{}') as { definition_id?: number }).definition_id ?? null; } catch { return null; }
          })(),
        },
      };
    },
  },
};
