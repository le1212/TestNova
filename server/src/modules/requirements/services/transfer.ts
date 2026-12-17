/** 需求导入确认、导出数据与思维导图应用服务。 */
import { asyncDb } from '../../../db.js';
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { normalizeCategory, projectEndpointsAsync } from './pointNormalize.js';
import { listRequirementPointsFullAsync } from '../repositories/pointQueries.js';
import { findRequirementRowAsync } from '../repositories/requirements.js';
import {
  insertRequirementForImport,
  insertRequirementPointForImport,
  listRequirementMindmapPoints,
} from '../repositories/documents.js';

export interface RequirementImportPointInput {
  title?: unknown;
  description?: unknown;
  priority?: unknown;
  category?: unknown;
  code?: unknown;
}

export interface RequirementImportConfirmInput {
  project_id?: unknown;
  name?: unknown;
  source_file?: unknown;
  raw_content?: unknown;
  points?: unknown;
}

export interface RequirementImportConfirmResult {
  id: number;
  name: string;
  imported: number;
  duplicate_codes: string[];
}

/**
 * 确认保存导入需求：文档与需求点在同一事务内落库；编号重复只留首个，其余置空。
 */
export async function confirmRequirementImport(
  input: RequirementImportConfirmInput,
  user: { display_name?: string; username?: string } | undefined,
): Promise<RequirementImportConfirmResult> {
  const projectId = Number(input.project_id);
  const docName = String(input.name || '').trim();
  const points = Array.isArray(input.points) ? input.points as RequirementImportPointInput[] : [];
  const actor = user?.display_name || user?.username || '';
  let duplicateCodes: string[] = [];
  const reqId = await asyncDb.tx(async (tx) => {
    // 导入时规范化分类：混写的「端 / 页面」拆开，端落回需求点 endpoint_id
    const endpoints = await projectEndpointsAsync(projectId, tx);
    const id = await insertRequirementForImport({
      projectId,
      name: docName,
      sourceFile: String(input.source_file || ''),
      createdBy: actor,
      rawContent: String(input.raw_content || ''),
    }, tx);
    // (requirement_id, code) 唯一（迁移053）：AI 分片结构化会把同一编号带回多个点，批内去重只留首个，其余置空
    const seenCodes = new Set<string>();
    const duplicates = new Set<string>();
    for (const [i, p] of points.entries()) {
      const title = String(p?.title || '').trim();
      if (!title) continue;
      const normalized = normalizeCategory(String(p?.category || ''), endpoints);
      const rawCode = String(p?.code || '').trim().slice(0, 100);
      let code: string | null = rawCode || null;
      if (code && seenCodes.has(code)) {
        duplicates.add(code);
        code = null;
      } else if (code) {
        seenCodes.add(code);
      }
      await insertRequirementPointForImport({
        requirementId: id,
        title: title.slice(0, 300),
        description: String(p?.description || '').slice(0, 10000),
        priority: ['P0', 'P1', 'P2', 'P3'].includes(String(p?.priority)) ? String(p.priority) : 'P2',
        category: normalized.category.slice(0, 100),
        code,
        endpointId: normalized.endpointId,
        sort: i + 1,
      }, tx);
    }
    duplicateCodes = [...duplicates];
    return id;
  });
  scheduleProjectIndex(projectId);
  logAudit(
    actor,
    'req_import',
    `req:${reqId}`,
    `确认保存需求「${docName}」${points.length} 个需求点${duplicateCodes.length ? `，重复编号已去重：${duplicateCodes.join('、')}` : ''}`,
  );
  return { id: reqId, name: docName, imported: points.length, duplicate_codes: duplicateCodes };
}

/** 导出所需文档与需求点；文档不存在返回 null。 */
export async function getRequirementExportData(requirementId: number): Promise<{
  doc: any;
  points: any[];
} | null> {
  const doc = await findRequirementRowAsync(requirementId);
  if (!doc) return null;
  return { doc, points: await listRequirementPointsFullAsync(requirementId) };
}

/** 思维导图数据：按分类分组，附带 AI 分析缓存与用例/场景计数。 */
export async function getRequirementMindmap(requirementId: number): Promise<Record<string, unknown> | null> {
  const doc = await findRequirementRowAsync(requirementId);
  if (!doc) return null;
  const points = await listRequirementMindmapPoints(requirementId);
  const groups = new Map<string, any[]>();
  for (const p of points) {
    const cat = p.category?.trim() || '其他';
    if (!groups.has(cat)) groups.set(cat, []);
    let aiAnalysis: any = null;
    if (p.ai_content_json) {
      try { aiAnalysis = JSON.parse(p.ai_content_json); } catch { aiAnalysis = { markdown: p.ai_content_json }; }
      aiAnalysis = {
        ...aiAnalysis,
        code: p.ai_code,
        type: p.ai_type,
        category: p.ai_category,
        status: p.ai_status,
        schema_version: p.ai_schema_version,
        updated_at: p.ai_updated_at,
      };
    }
    groups.get(cat)!.push({
      id: p.id,
      title: p.title,
      description: (p.description || '').slice(0, 120),
      priority: p.priority,
      status: p.status,
      case_count: p.case_count || 0,
      scenario_count: p.scenario_count || 0,
      aiAnalysis,
    });
  }
  return {
    id: doc.id,
    name: doc.name,
    version: doc.version || '',
    description: doc.description || '',
    groups: [...groups.entries()].map(([name, items]) => ({ name, items })),
  };
}
