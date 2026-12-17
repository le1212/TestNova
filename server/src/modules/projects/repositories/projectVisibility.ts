/**
 * 项目可见性谓词（唯一事实源）：普通用户只能看到自己作为成员的项目。
 * 管理员由调用方直通，不拼接该条件；调用方自行决定前缀是 WHERE 还是 AND。
 */
export const projectMemberVisibilitySql =
  'EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ?)';
