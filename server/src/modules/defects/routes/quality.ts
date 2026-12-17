/** 缺陷质量检查（AI 评审）：只产出建议与置信度，绝不修改缺陷本身。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import * as defects from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerDefectQualityRoutes(router: Router): void {
  router.get('/:id/quality-check', requireRole(ACTIVE_ROLES), route('defects.quality', async (ctx: AppContext) => {
    ctx.body = await defects.getDefectQualityCheck(ctx.state.user, Number(ctx.params.id));
  }));

  router.post('/:id/quality-check', requireRole(ACTIVE_ROLES), route('defects.quality', async (ctx: AppContext) => {
    ctx.body = await defects.runDefectQualityCheck(ctx.state.user, Number(ctx.params.id));
  }));
}
