/** 用例详情读模型：关联需求点与知识库片段、执行历史。 */
import { searchKnowledge } from '../../../ai/knowledge.js';
import * as casesRepo from '../repositories/index.js';
import { assertPermission, fail, type CaseActor } from './shared.js';

export async function getCaseDetail(actor: CaseActor | undefined, rawCaseId: string) {
  const row: any = await casesRepo.findActiveCaseDetail(rawCaseId);
  if (!row) fail(404, '用例不存在');
  await assertPermission(actor, 'case.read', row.project_id);
  row.tags = JSON.parse(row.tags || '[]');
  row.steps = JSON.parse(row.steps || '[]');
  row.custom = JSON.parse(row.custom || '{}');
  row.endpoints = await casesRepo.listCaseEndpoints(rawCaseId);
  if (row.requirement_point_id) {
    const requirementPoint = await casesRepo.findRequirementPointDetail(Number(row.requirement_point_id));
    if (requirementPoint) {
      const requirementQuery = [
        requirementPoint.title,
        requirementPoint.description,
        (requirementPoint as any).category,
        requirementPoint.requirement_name,
      ].filter(Boolean).join('\n');
      const matchedSources = (await searchKnowledge(Number(row.project_id), requirementQuery, 20).catch(() => []))
        .filter((hit) => hit.source_type === 'requirement' && hit.source_id === Number(requirementPoint.requirement_id))
        .slice(0, 3)
        .map((hit) => ({
          title: hit.title,
          content: hit.content,
          score: hit.score,
          match: hit.match,
          source_id: hit.source_id,
        }));
      row.requirement = {
        id: requirementPoint.requirement_id,
        name: requirementPoint.requirement_name,
        version: requirementPoint.requirement_version || '',
        point_id: requirementPoint.id,
        point_title: requirementPoint.title,
        point_priority: requirementPoint.priority || 'P2',
        point_description: requirementPoint.description || '',
        document_description: requirementPoint.requirement_description || '',
        document_content: matchedSources.length
          ? matchedSources.map((source, index) => `片段 ${index + 1}（${source.match}，相关度 ${Math.round(source.score * 100)}%）\n${source.content}`).join('\n\n---\n\n')
          : '',
        document_sources: matchedSources,
      };
    }
  }
  const history = await casesRepo.listCaseExecutionHistory(rawCaseId);
  row.history = history.map((item) => ({
    ...item,
    snapshot: JSON.parse(String(item.snapshot || '{}')),
    attachments: JSON.parse(String(item.attachments || '[]')),
  }));
  return row;
}
