/** 项目创建服务：REST 与 MCP 共用同一套初始化（默认端、业务域、创建者授权）。 */
import { asyncDb } from '../db.js';
import type { AsyncDatabase } from '../db/async.js';
import { buildProjectCode } from '../modules/cases/public.js';
import {
  findProjectAdminRoleId,
  insertDefaultBusinessDomain,
  insertProjectEndpointWithSort,
  insertProjectMemberRole,
  insertProject,
} from '../modules/projects/index.js';

export interface ProjectCreateInput {
  name: string;
  code?: string | null;
  description?: string | null;
}

export interface ProjectCreator {
  id: number;
  username: string;
  display_name?: string;
}

/** 创建项目并完成内置初始化：五个默认被测端、六个公共业务域、创建者授予「全部权限」。 */
export async function createProject(
  input: ProjectCreateInput,
  creator: ProjectCreator,
  database: AsyncDatabase = asyncDb,
): Promise<{ id: number; code: string }> {
  const name = String(input.name || '').trim();
  if (!name) {
    throw new Error('项目名称不能为空');
  }
  const projectCode = buildProjectCode(String(input.code || '').trim() || name);
  const description = String(input.description || '');
  const projectId = await database.tx(async (tx) => {
    const newProjectId = await insertProject({ name, code: projectCode, description }, tx);
    const endpoints = [
      ['store_web', '门店 Web 端'],
      ['user_app', '用户端'],
      ['employee_app', '员工端'],
      ['ops_admin', '运营管理端'],
      ['shared_platform', '公共能力'],
    ];
    for (const [index, [key, label]] of endpoints.entries()) {
      await insertProjectEndpointWithSort(newProjectId, key, label, index, tx);
    }
    const domains = [
      ['用户与账号', 'identity', 'shared_platform'],
      ['权限与角色', 'access', 'shared_platform'],
      ['消息通知', 'notification', 'shared_platform'],
      ['支付结算', 'payment', 'shared_platform'],
      ['文件与附件', 'file', 'shared_platform'],
      ['数据字典', 'dictionary', 'shared_platform'],
    ];
    for (const [index, [domainName, domainCode, endpointKey]] of domains.entries()) {
      await insertDefaultBusinessDomain(
        { projectId: newProjectId, name: domainName, code: domainCode, sort: index, endpointKey },
        tx,
      );
    }
    // 创建人直接授予「全部权限」，保证其可立即管理成员与全部项目事务
    const ownerRole = await findProjectAdminRoleId(tx);
    if (ownerRole) await insertProjectMemberRole(newProjectId, creator.id, ownerRole.id, tx);
    return newProjectId;
  });
  return { id: projectId, code: projectCode };
}
