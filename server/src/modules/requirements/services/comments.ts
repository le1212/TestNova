/** 需求点留言应用服务：点 → 文档 → 项目成员关系守卫与留言读写。 */
import { ApiError } from '../../../errors.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import {
  findRequirementPointAccess,
  insertRequirementPointComment,
  listRequirementPointComments,
  type RequirementPointCommentRow,
} from '../repositories/comments.js';

/** 需求点访问判定：点 → 所属文档 → 项目成员关系；不存在或非成员一律视为不存在。 */
async function assertPointAccess(pointId: number, userId?: number): Promise<void> {
  const point = await findRequirementPointAccess(pointId);
  if (!point || !(await canAccessProjectAsync(Number(userId || 0), point.project_id))) {
    throw new ApiError(404, '需求点不存在', { error: '需求点不存在' });
  }
}

export async function listRequirementPointCommentsForUser(
  pointId: number,
  userId?: number,
): Promise<RequirementPointCommentRow[]> {
  await assertPointAccess(pointId, userId);
  return listRequirementPointComments(pointId);
}

export async function addRequirementPointComment(
  pointId: number,
  body: { content?: unknown } | undefined,
  user: { id?: number; username?: string; display_name?: string } | undefined,
): Promise<{ id: number }> {
  await assertPointAccess(pointId, user?.id);
  const content = String(body?.content || '').trim();
  if (!content) throw new ApiError(400, '留言内容不能为空', { error: '留言内容不能为空' });
  const id = await insertRequirementPointComment(
    pointId,
    user?.display_name || user?.username || '',
    content.slice(0, 2000),
  );
  return { id };
}
