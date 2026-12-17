/**
 * 系统管理员（系统级能力 / UI 标识）的统一判断。
 * 业务权限（项目成员、用例编辑、缺陷流转等）必须走后端权限码或 hasPermission，
 * 禁止用本函数替代项目级权限判断，否则会误挡自定义角色。
 */
export function isSystemAdmin(
  user: { role?: string; is_system_admin?: boolean } | null | undefined,
): boolean {
  return Boolean(user && (user.role === 'admin' || user.is_system_admin));
}

/**
 * 项目内权限码判定：系统管理员直通；其他用户按 /projects 下发的 my_permissions 判断。
 * 业务权限只能走本函数或后端 hasPermission，禁止再按 role 码猜测。
 */
export function can(
  user: { role?: string; is_system_admin?: boolean } | null | undefined,
  project: { my_permissions?: string | null } | null | undefined,
  code: string,
): boolean {
  if (isSystemAdmin(user)) return true;
  return String(project?.my_permissions || '')
    .split(',')
    .map((item) => item.trim())
    .includes(code);
}
