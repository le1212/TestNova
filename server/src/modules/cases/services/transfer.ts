/** 用例复制/移动到其他项目。 */
import { asyncDb, now } from '../../../db.js';
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { assignGeneratedCaseIdentifier } from './caseIdentifier.js';
import * as casesRepo from '../repositories/index.js';
import { assertPermission, fail, type CaseActor, CASE_NOT_FOUND } from './shared.js';

export async function transferCases(actor: CaseActor | undefined, body: Record<string, any> | undefined) {
  const caseIds: number[] = [...new Set<number>((body?.case_ids || []).map(Number).filter((id: number) => Number.isInteger(id) && id > 0))];
  const targetProjectId = Number(body?.target_project_id);
  const targetModuleId = body?.target_module_id ? Number(body.target_module_id) : null;
  const mode = body?.mode === 'move' ? 'move' : 'copy';
  if (!caseIds.length || !targetProjectId) fail(400, 'case_ids_and_target_project_required');
  const sourceRows = await casesRepo.listCasesForTransfer(caseIds);
  if (sourceRows.length !== caseIds.length) fail(404, CASE_NOT_FOUND);
  const sourceProjectIds = [...new Set(sourceRows.map((row) => Number(row.project_id)))];
  const sourceProjectId = Number(sourceProjectIds[0]);
  if (sourceProjectIds.length !== 1 || sourceProjectId === targetProjectId) fail(400, 'invalid_target_project');
  await assertPermission(actor, 'case.read', sourceProjectId);
  if (mode === 'move') await assertPermission(actor, 'case.write', sourceProjectId);
  await assertPermission(actor, 'case.write', targetProjectId);
  if (!await casesRepo.findProjectById(targetProjectId)) fail(404, 'project_not_found');
  if (targetModuleId && !await casesRepo.findModuleInProject(targetModuleId, targetProjectId)) {
    fail(400, 'target_module_not_found');
  }
  const createdIds: number[] = [];
  await asyncDb.tx(async (tx) => {
    for (const row of sourceRows) {
      const id = await casesRepo.insertTransferCase(row, targetProjectId, targetModuleId, tx);
      await assignGeneratedCaseIdentifier(targetProjectId, targetModuleId, id, tx);
      const keyRows = await casesRepo.listCaseEndpointKeys(row.id, tx);
      if (keyRows.length) {
        await casesRepo.insertCaseEndpointMappings(id, targetProjectId, keyRows.map((keyRow) => keyRow.k), tx);
      }
      createdIds.push(id);
    }
    if (mode === 'move') await casesRepo.moveCasesToTrash(caseIds, now(), tx);
  });
  scheduleProjectIndex(sourceProjectId);
  scheduleProjectIndex(targetProjectId);
  logAudit(
    actor?.display_name || actor?.username,
    `case_${mode}`,
    `cases:${caseIds.join(',')}`,
    `${mode === 'copy' ? '复制' : '移动'} ${caseIds.length} 条用例到项目 ${targetProjectId}`,
  );
  return { mode, source_ids: caseIds, case_ids: createdIds, count: createdIds.length };
}
