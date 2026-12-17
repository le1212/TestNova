/** AI 用例导入用例（复用导入管线）。 */
import { asyncDb } from '../../../db.js';
import { ApiError } from '../../../errors.js';
import type { AuthedUser } from '../../../auth.js';
import { importAiCases, CaseImportError } from './caseImportAi.js';
import { assertPermission, fail, type CaseActor } from './shared.js';

export async function importAiCasesForActor(
  actor: CaseActor | undefined,
  body: Record<string, any> | undefined,
) {
  const projectId = Number(body?.project_id);
  await assertPermission(actor, 'case.import', projectId);
  if (!Array.isArray(body?.cases) || !body!.cases.length) fail(400, '没有可导入的用例');
  try {
    return await importAiCases(asyncDb, body || {}, actor as AuthedUser);
  } catch (error) {
    if (error instanceof CaseImportError) {
      throw new ApiError(error.status, String(error.payload.error || '用例导入失败'), error.payload);
    }
    throw error;
  }
}
