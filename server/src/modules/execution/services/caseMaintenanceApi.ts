/** 执行维护的路由适配层：路由不持有连接句柄，由本层绑定默认 asyncDb。 */
import { asyncDb } from '../../../db.js';
import {
  getMaintenanceStatus,
  maintainExecutionCase,
  undoExecutionCaseMaintenance,
  type MaintainExecutionCaseInput,
} from './caseMaintenance.js';
import { collectInstructionContext } from './instructionMaintain.js';

export function maintainExecutionCaseForRoute(input: MaintainExecutionCaseInput) {
  return maintainExecutionCase(asyncDb, input);
}

export function getMaintenanceStatusForRoute(roundId: number, caseId: number) {
  return getMaintenanceStatus(asyncDb, roundId, caseId);
}

export function undoExecutionCaseMaintenanceForRoute(input: {
  roundId: number;
  caseId: number;
  userId?: number | null;
  userName?: string | null;
}) {
  return undoExecutionCaseMaintenance(asyncDb, input);
}

export function collectInstructionContextForRoute(
  roundId: number,
  caseId: number,
  base?: Parameters<typeof collectInstructionContext>[3],
) {
  return collectInstructionContext(asyncDb, roundId, caseId, base);
}
