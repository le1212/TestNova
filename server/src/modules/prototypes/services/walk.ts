/** 原型域应用服务：walk。 */
import { buildVisionGroups } from './registry.js';
import { loadRequirementForActor, requireVisionReady, visionGroupsUnavailableMessage } from './vision.js';
import { createHash } from 'node:crypto';
import { now } from '../../../db.js';
import { logAudit } from '../../platform/public.js';
import { AiError, getAiConfig } from '../../../ai/client.js';
import { resolvePrototypeEndpoint } from './endpointBinding.js';
import { visionReady, walkProtoConsistency } from '../../../ai/protoVision.js';
import * as prototypesRepo from '../repositories/prototypes.js';
/** 画板文件定位与 MIME 判定复用既有原型存储实现（路由只做文件流输出）。 */
export { contentTypeOf, resolveBoardFile } from './index.js';

import { actorName, fail, type PrototypeActor } from './shared.js';

export async function walkConsistency(
  actor: PrototypeActor,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const requirementId = Number(body?.requirement_id);
  if (!requirementId) fail(400, '缺少需求文档 ID');
  const doc = await loadRequirementForActor(actor, requirementId);
  requireVisionReady();
  const built = await buildVisionGroups(requirementId, body?.groups);
  if (!built.groups.length) fail(400, visionGroupsUnavailableMessage('走查', built.droppedGroups, built.droppedBoards));
  // 走查面必须是单一原型：缓存行带 prototype_id（GET 按原型取行），面板一次也只送当前原型的绑定
  if (built.prototypeIds.size !== 1) fail(400, '走查的画板必须属于同一个原型：请在原型查看器中逐个原型走查');
  const prototypeId = [...built.prototypeIds][0];
  const groups = built.groups;
  const sourceHash = createHash('sha256')
    .update(JSON.stringify(groups.map((g) => ({ s: g.section_id, t: g.section_title, x: g.text.length, b: g.boards.map((b) => b.id) }))))
    .digest('hex');
  // walk_snapshot 是客户端发起时的绑定快照：恢复展示时与当前快照如实比对，变化即标「已过期」
  const walkSnapshot = String(body?.walk_snapshot || '').slice(0, 100000);
  const startedAt = Date.now();
  let outcome: Awaited<ReturnType<typeof walkProtoConsistency>>;
  try {
    outcome = await walkProtoConsistency(doc.project_id, groups, {
      endpoint: (await resolvePrototypeEndpoint(doc.project_id, prototypeId))?.endpoint ?? undefined,
    });
  } catch (error) {
    if (error instanceof AiError) fail(502, error.message);
    throw error;
  }
  const runId = await prototypesRepo.insertConsistencyRun({
    requirementId,
    projectId: doc.project_id,
    prototypeId,
    walkSnapshot,
    sourceHash,
    diffsJson: JSON.stringify(outcome.diffs),
    warningsJson: JSON.stringify(outcome.warnings),
    failuresJson: JSON.stringify(outcome.failures),
    groupCount: groups.length,
    boardCount: groups.reduce((sum, g) => sum + g.boards.length, 0),
    model: getAiConfig().model,
    createdByUserId: actor.id || null,
    createdAt: now(),
  });
  logAudit(
    actorName(actor),
    'proto_consistency_walk',
    `req:${requirementId}`,
    `走查 ${groups.length} 个绑定组，发现 ${outcome.diffs.length} 处差异`,
  );
  return {
    run_id: runId,
    group_count: groups.length,
    board_count: groups.reduce((sum, g) => sum + g.boards.length, 0),
    latency_ms: Date.now() - startedAt,
    diffs: outcome.diffs,
    warnings: outcome.warnings,
    failures: outcome.failures,
  };
}

/** 最近一次走查结果（按需求 + 原型取行）：画板图鉴权同口径，页面打开时恢复展示。 */
export async function latestConsistencyWalk(
  actor: PrototypeActor,
  rawRequirementId: unknown,
  rawPrototypeId: unknown,
): Promise<Record<string, unknown>> {
  const requirementId = Number(rawRequirementId);
  const prototypeId = Number(rawPrototypeId);
  if (!requirementId) fail(400, '缺少需求文档 ID');
  if (!prototypeId) fail(400, '缺少原型 ID');
  await loadRequirementForActor(actor, requirementId);
  const row = await prototypesRepo.findLatestConsistencyRun(requirementId, prototypeId);
  const creatorName = row?.created_by_user_id
    ? await prototypesRepo.findUserDisplayName(row.created_by_user_id)
    : null;
  return {
    run: row ? {
      id: row.id,
      diffs: JSON.parse(row.diffs_json || '[]'),
      warnings: JSON.parse(row.warnings_json || '[]'),
      failures: JSON.parse(row.failures_json || '[]'),
      group_count: row.group_count,
      board_count: row.board_count,
      walk_snapshot: row.walk_snapshot || '',
      model: row.model,
      creator_name: creatorName || null,
      created_at: row.created_at,
    } : null,
    available: visionReady(),
  };
}

/* ---------- 需求章节 ↔ 画板绑定 ---------- */
