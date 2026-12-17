/**
 * 用例/模块管理写工具（move/delete/restore + module CRUD/merge）：从 writeTools 拆出，
 * 使主文件低于 600 行上限（AGENTS §2.11）。依赖经参数注入，避免反向 import 主文件。
 */
import { asyncDb, now } from '../db.js';
import type { AgentTool, ToolContext, ToolResult } from './types.js';
import { fail, projectId } from './toolHelpers.js';
import { findCaseRowById, moveCasesToTrash } from '../modules/cases/index.js';
import { clearCasesModuleForModules, deleteModuleRows, restoreCaseWithUpdatedAt, moveAgentCaseSync } from '../modules/ai/index.js';
import { collectModuleSubtree, ensureModulePath, mergeModules } from '../services/modules.js';
import { findModuleInProject, listProjectModuleBriefRows, updateModule } from '../modules/modtree/public.js';
import { buildModuleCode } from '../modules/cases/public.js';

/** 宿主注入的共享依赖：loadCase/resolveModule/mayWriteAiCase/refreshIdentifier/scheduleProjectIndex/logAudit 均为 writeTools 内部实现。 */
export interface CaseModuleToolDeps {
  loadCase: (caseId: number) => Promise<any>;
  resolveModule: (ctx: ToolContext, input: any) => Promise<{ ok: true; id: number | null; label: string | null } | { ok: false; error: string }>;
  mayWriteAiCase: (ctx: ToolContext, author: any) => boolean;
  refreshIdentifier: (pid: number, caseId: number, _oldModuleId: any, _newModuleId: number | null, _externalId: string | null) => Promise<void>;
  scheduleProjectIndex: (pid: number) => void;
  logAudit: (_user: string | undefined, _action: string, _target: string, _detail: string) => void;
}

export function createCaseModuleTools(deps: CaseModuleToolDeps): AgentTool[] {
  const { loadCase, resolveModule, mayWriteAiCase, refreshIdentifier, scheduleProjectIndex, logAudit } = deps;
  const moveCasesTool: AgentTool = {
    name: 'move_cases',
    description: '批量移动用例到目标模块（保留用例内容）。仅可移动自己是负责人或管理员的用例；越权的用例会被跳过并在结果中列出。',
    inputSchema: {
      type: 'object',
      properties: {
        case_ids: { type: 'array', items: { type: 'integer' }, description: '要移动的用例 ID 列表' },
        module_id: { type: 'integer', description: '目标模块 ID' },
        module_path: { type: 'string', description: '目标模块路径，如「门店端 / 员工管理」；未知模块 ID 时优先给路径' },
      },
      required: ['case_ids'],
    },
    isReadOnly: () => false,
    async call(input: any, ctx: ToolContext): Promise<ToolResult> {
      const pid = projectId(ctx);
      if (!pid) return fail('缺少当前项目');
      const caseIds = (Array.isArray(input.case_ids) ? input.case_ids : []).map(Number).filter(Number.isFinite);
      if (!caseIds.length) return fail('缺少要移动的用例 ID');
      const module = await resolveModule(ctx, input);
      if (!module.ok) return fail(module.error);
      if (!module.id) return fail('请提供目标模块');
      const targetModuleId = module.id;
      let moved = 0;
      const skipped: number[] = [];
      await asyncDb.tx(async () => {
        for (const caseId of caseIds) {
          const existing = await loadCase(caseId);
          if (!existing || Number(existing.project_id) !== pid || Number(existing.module_id) === module.id) continue;
          if (!mayWriteAiCase(ctx, existing.author)) { skipped.push(caseId); continue; }
          await moveAgentCaseSync(caseId, existing, targetModuleId, now());
          await refreshIdentifier(pid, caseId, existing.module_id, targetModuleId, existing.external_id);
          moved++;
        }
      });
      scheduleProjectIndex(pid);
      logAudit(ctx.userId || 'ai-agent', 'ai_cases_move', `project:${pid}`, `移动 ${moved} 条用例到「${module.label}」`);
      return { success: true, data: { moved, module_id: module.id, module: module.label, skipped } };
    },
  };

  const deleteCasesTool: AgentTool = {
    name: 'delete_cases',
    description: '批量删除用例（进入回收站，可恢复）。仅可删除自己是负责人或管理员的用例。',
    inputSchema: {
      type: 'object',
      properties: { case_ids: { type: 'array', items: { type: 'integer' }, description: '要删除的用例 ID 列表' } },
      required: ['case_ids'],
    },
    isReadOnly: () => false,
    async call(input: any, ctx: ToolContext): Promise<ToolResult> {
      const pid = projectId(ctx);
      if (!pid) return fail('缺少当前项目');
      const caseIds = (Array.isArray(input.case_ids) ? input.case_ids : []).map(Number).filter(Number.isFinite);
      if (!caseIds.length) return fail('缺少要删除的用例 ID');
      let deleted = 0;
      const skipped: number[] = [];
      await asyncDb.tx(async () => {
        for (const caseId of caseIds) {
          const existing = await loadCase(caseId);
          if (!existing || Number(existing.project_id) !== pid) continue;
          if (!mayWriteAiCase(ctx, existing.author)) { skipped.push(caseId); continue; }
          await moveCasesToTrash([caseId], now());
          deleted++;
        }
      });
      scheduleProjectIndex(pid);
      logAudit(ctx.userId || 'ai-agent', 'ai_cases_delete', `project:${pid}`, `删除 ${deleted} 条用例（进回收站）`);
      return { success: true, data: { deleted, skipped, location: '回收站' } };
    },
  };

  const restoreCasesTool: AgentTool = {
    name: 'restore_cases',
    description: '从回收站批量恢复用例。仅可恢复自己是负责人或管理员的用例。',
    inputSchema: {
      type: 'object',
      properties: { case_ids: { type: 'array', items: { type: 'integer' }, description: '要恢复的用例 ID 列表' } },
      required: ['case_ids'],
    },
    isReadOnly: () => false,
    async call(input: any, ctx: ToolContext): Promise<ToolResult> {
      const pid = projectId(ctx);
      if (!pid) return fail('缺少当前项目');
      const caseIds = (Array.isArray(input.case_ids) ? input.case_ids : []).map(Number).filter(Number.isFinite);
      if (!caseIds.length) return fail('缺少要恢复的用例 ID');
      let restored = 0;
      const skipped: number[] = [];
      await asyncDb.tx(async () => {
        for (const caseId of caseIds) {
          const row = await findCaseRowById(caseId);
          if (!row || Number(row.project_id) !== pid || !row.deleted_at) continue;
          if (!mayWriteAiCase(ctx, row.author)) { skipped.push(caseId); continue; }
          await restoreCaseWithUpdatedAt(caseId, now());
          restored++;
        }
      });
      scheduleProjectIndex(pid);
      logAudit(ctx.userId || 'ai-agent', 'ai_cases_restore', `project:${pid}`, `恢复 ${restored} 条用例`);
      return { success: true, data: { restored, skipped } };
    },
  };
  const createModuleTool: AgentTool = {
    name: 'create_module',
    description: '创建模块（支持按路径一次创建多级，如「门店端 / 员工管理」；已有节点按名称复用）。',
    inputSchema: {
      type: 'object',
      properties: { module_path: { type: 'string', description: '模块路径，分隔符可用 / 或 >，最多 3 级' } },
      required: ['module_path'],
    },
    isReadOnly: () => false,
    async call(input: any, ctx: ToolContext): Promise<ToolResult> {
      const pid = projectId(ctx);
      if (!pid) return fail('缺少当前项目');
      const resolved = await ensureModulePath(pid, String(input.module_path || '').split(/\s*[/>＞／]\s*/));
      if (!resolved.module_id) return fail('请提供模块路径');
      logAudit(ctx.userId || 'ai-agent', 'ai_module_create', `project:${pid}`, `创建模块「${resolved.modules.map((node: { name: string }) => node.name).join(' / ')}」`);
      return { success: true, data: { module_id: resolved.module_id, modules: resolved.modules, location: '用例库' } };
    },
  };

  const renameModuleTool: AgentTool = {
    name: 'rename_module',
    description: '重命名模块（可选同步更新模块代码）。',
    inputSchema: {
      type: 'object',
      properties: {
        module_id: { type: 'integer', description: '模块 ID' },
        name: { type: 'string', description: '新名称' },
        code: { type: 'string', description: '模块代码，可省略（默认按名称生成）' },
      },
      required: ['module_id', 'name'],
    },
    isReadOnly: () => false,
    async call(input: any, ctx: ToolContext): Promise<ToolResult> {
      const pid = projectId(ctx);
      if (!pid) return fail('缺少当前项目');
      const moduleId = Number(input.module_id);
      const name = String(input.name || '').trim();
      if (!name) return fail('模块名称不能为空');
      if (!(await findModuleInProject(moduleId, pid))) return fail('模块不存在或不属于当前项目');
      await updateModule(moduleId, { name, code: buildModuleCode(String(input.code || '').trim() || name, moduleId) });
      scheduleProjectIndex(pid);
      logAudit(ctx.userId || 'ai-agent', 'ai_module_rename', `module:${moduleId}`, `重命名模块为「${name}」`);
      return { success: true, data: { module_id: moduleId, name } };
    },
  };

  const deleteModuleTool: AgentTool = {
    name: 'delete_module',
    description: '删除模块及其全部子模块；其下用例自动转为「未分类」（不会删除用例）。',
    inputSchema: {
      type: 'object',
      properties: { module_id: { type: 'integer', description: '模块 ID' } },
      required: ['module_id'],
    },
    isReadOnly: () => false,
    async call(input: any, ctx: ToolContext): Promise<ToolResult> {
      const pid = projectId(ctx);
      if (!pid) return fail('缺少当前项目');
      const moduleId = Number(input.module_id);
      const moduleRow = (await listProjectModuleBriefRows(pid)).find((row: { id: number; name: string }) => Number(row.id) === moduleId);
      if (!moduleRow) return fail('模块不存在或不属于当前项目');
      const subtree = await collectModuleSubtree(pid, moduleId);
      let affectedCases = 0;
      await asyncDb.tx(async (tx) => {
        affectedCases = await clearCasesModuleForModules(subtree, now(), tx);
        await deleteModuleRows(subtree, tx);
      });
      scheduleProjectIndex(pid);
      logAudit(ctx.userId || 'ai-agent', 'ai_module_delete', `project:${pid}`, `删除模块「${moduleRow.name}」（${affectedCases} 条用例转未分类）`);
      return { success: true, data: { deleted_modules: subtree, module: moduleRow.name, unclassified_cases: affectedCases } };
    },
  };

  const mergeModulesTool: AgentTool = {
    name: 'merge_modules',
    description: '合并模块：源模块（含其子模块）下的全部用例并入目标模块，随后删除源模块子树。也可用于清理重复模块。',
    inputSchema: {
      type: 'object',
      properties: {
        source_id: { type: 'integer', description: '被合并的源模块 ID' },
        target_id: { type: 'integer', description: '目标模块 ID（不能在源模块子树内）' },
      },
      required: ['source_id', 'target_id'],
    },
    isReadOnly: () => false,
    async call(input: any, ctx: ToolContext): Promise<ToolResult> {
      const pid = projectId(ctx);
      if (!pid) return fail('缺少当前项目');
      try {
        const result = await mergeModules(pid, Number(input.source_id), Number(input.target_id));
        scheduleProjectIndex(pid);
        logAudit(ctx.userId || 'ai-agent', 'ai_module_merge', `project:${pid}`, `模块合并：移动 ${result.moved_cases} 条用例，删除 ${result.removed_modules.length} 个模块`);
        return { success: true, data: result };
      } catch (error: any) {
        return fail(error?.message || '模块合并失败');
      }
    },
  };

  return [moveCasesTool, deleteCasesTool, restoreCasesTool, createModuleTool, renameModuleTool, deleteModuleTool, mergeModulesTool];
}
