/** 需求点分类规范化：历史导入把「端 / 页面」混写进 category（如「门店 Web 端 / 员工管理」），
 *  这里拆出端归属、保留纯分类，保证导航骨架干净、端信息不再藏在分类名里。
 *  纯匹配逻辑在 requirementPointMatch（迁移场景使用，不能触碰 db）；本模块只补项目端查询后 re-export。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { listProjectEndpointRefs } from '../../prototypes/public.js';
import type { EndpointRef } from './pointMatch.js';

export { normalizeCategory, matchEndpointInText, type EndpointRef, type NormalizedCategory } from './pointMatch.js';

export async function projectEndpointsAsync(projectId: number, database: AsyncQueryable = asyncDb): Promise<EndpointRef[]> {
  return listProjectEndpointRefs(projectId, database);
}
