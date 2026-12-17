/** AI 能力：变更推送 → 回归用例影响分析（只产出候选，人工确认）。 */
import { asyncDb } from '../../db.js';
import { hasPermissionAsync } from '../../rbac.js';
import { analyzePushAsync } from '../../services/regression/matcher.js';

import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition } from './types.js';
import { findPushProjectId } from '../../modules/ai/index.js';

export const regressionMatchCapability: AiCapabilityDefinition = {
  id: 'regression-match',
  label: '变更推送 AI 回归匹配',
  description: '按推送变更召回受影响用例并生成 must/optional 候选与证据链，只产出建议。',
  inputSchema: {
    type: 'object',
    properties: { push_id: { type: 'integer', description: 'GitLab 推送 ID' } },
    required: ['push_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findPushProjectId(Number(input.push_id), database);
    if (!row) throw new CapabilityError(404, 'push_not_found', '推送不存在');
    return Number(row.project_id) || null;
  },
  // 分析会写入 regression_candidates，与旧 GitLab 路由同口径要求执行写权限
  authorize: async (ctx) => {
    if (!await hasPermissionAsync(ctx.userKey, 'execution.write', ctx.projectId, ctx.database)) {
      throw new CapabilityError(403, 'permission_denied', '缺少权限：execution.write');
    }
  },
  run: async (ctx) => ({
    // 能力上下文的 database 是同步连接：为写入链路包一层异步封装（同一底层连接、独立串行队列；
    // authorize 的同步权限校验先于 run 执行，无并发重叠）
    data: await analyzePushAsync(asyncDb, Number(ctx.payload.push_id)),
  }),
  timeoutMs: 300_000,
  auditAction: 'ai_regression_match',
};
