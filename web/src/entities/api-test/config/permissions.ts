/**
 * 接口用例/定义写入口的前端权限判定（ApiTest 与 DefinitionWorkbench 共用）。
 *
 * 后端权威口径是项目权限码（当前为 case.write / api_test.write 同源授予），
 * 前端只读 /projects 下发的 my_permissions，不再按角色码猜测，避免误挡自定义角色。
 */
import { can } from '../../../shared/lib/permissions';

export function canWriteApiAssets(
  user: { role?: string; is_system_admin?: boolean } | null | undefined,
  project: { my_permissions?: string | null } | null | undefined,
): boolean {
  return can(user, project, 'api_test.write');
}
