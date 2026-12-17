/** 生成稳定的英文标识，并为历史数据补齐标识。SQL 在 modules/cases/repositories/identifier.ts。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import {
  assignCaseExternalIdIfEmpty,
  findModuleIdentifier,
  findProjectIdentifier,
  listCaseIdentifiers,
  listModuleIdentifiers,
  listProjectIdentifiers,
  updateCaseExternalId,
  updateProjectCode,
} from '../repositories/identifier.js';
import { updateModuleCode } from '../../modtree/public.js';

const TERM_CODES: Array<[string, string]> = [
  ['星测商城管理', 'YKGL'], ['星测商城', 'XCSB'], ['用户端', 'USR'], ['员工端', 'EMP'], ['门店端', 'STORE'], ['管理端', 'ADMIN'], ['运营端', 'OPS'],
  ['系统后台管理', 'SYS'], ['角色管理', 'ROL'], ['菜单管理', 'MENU'], ['系统管理', 'SYS'],
  ['登录', 'LOGIN'], ['注册', 'SIGNUP'], ['密码', 'PWD'], ['用户', 'USER'], ['订单', 'ORDER'], ['支付', 'PAY'], ['首页', 'HOME'],
  ['设置', 'SETTINGS'], ['接口', 'API'], ['需求', 'REQ'], ['测试', 'TEST'], ['执行', 'EXEC'], ['版本', 'VER'], ['报告', 'REPORT'],
  ['模块', 'MOD'], ['权限', 'AUTH'], ['角色', 'ROLE'], ['通知', 'NOTICE'], ['消息', 'MSG'], ['搜索', 'SEARCH'], ['上传', 'UPLOAD'],
  ['下载', 'DOWNLOAD'], ['列表', 'LIST'], ['详情', 'DETAIL'], ['新增', 'CREATE'], ['编辑', 'EDIT'], ['删除', 'DELETE'], ['审批', 'APPROVAL'],
];

export function toIdentifierCode(value: unknown, fallback: string): string {
  let text = String(value || '').trim().toUpperCase();
  for (const [term, code] of TERM_CODES) text = text.split(term).join(`-${code}-`);
  const normalized = text
    .replace(/[\\/\s]+/g, '-')
    .replace(/[^A-Z0-9_-]/g, '')
    .replace(/[_-]+/g, '-')
    .replace(/^-|-$/g, '');
  return normalized || fallback;
}

/** 由已解析的项目 / 模块标识拼出用例标识，供单条生成与批量回填共用。 */
function composeCaseIdentifier(projectCode: string, moduleCode: string, caseId: number): string {
  return `${projectCode}-${moduleCode}-${String(caseId).padStart(6, '0')}`;
}

/**
 * 标识末尾使用数据库自增 ID，因此删除数据后也不会复用旧标识：PROJECT-MODULE-000123。
 */
export async function buildCaseIdentifier(
  projectId: number,
  moduleId: number | null | undefined,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string> {
  const project = await findProjectIdentifier(projectId, database);
  const module = moduleId ? await findModuleIdentifier(moduleId, projectId, database) : null;
  return composeCaseIdentifier(
    toIdentifierCode(project?.code || project?.name, `PROJECT${projectId}`),
    toIdentifierCode(module?.code || module?.name, 'GENERAL'),
    caseId
  );
}

export function buildProjectCode(name: string, projectId?: number): string {
  return toIdentifierCode(name, projectId ? `PROJECT${projectId}` : 'PROJECT');
}

export function buildModuleCode(name: string, moduleId?: number): string {
  return toIdentifierCode(name, moduleId ? `MOD${moduleId}` : 'MOD');
}

export async function assignGeneratedCaseIdentifier(projectId: number, moduleId: number | null | undefined, caseId: number, database: AsyncQueryable = asyncDb): Promise<string> {
  const identifier = await buildCaseIdentifier(projectId, moduleId, caseId, database);
  await assignCaseExternalIdIfEmpty(caseId, identifier, database);
  return identifier;
}

/**
 * 将历史数据和导入数据统一到仅使用英文的用例标识格式。
 *
 * 每次启动都会执行，因此必须幂等：项目 / 模块标识一次性预加载成映射（原实现对每行各查两次库），
 * 只在计算结果与库中值不同时才写，数据已正确时零写入。返回实际更新的行数。
 */
export async function backfillCaseIdentifiers(): Promise<number> {
  const projects = await listProjectIdentifiers();
  const modules = await listModuleIdentifiers();
  const rows = await listCaseIdentifiers();
  const projectCodes = new Map<number, string>(
    projects.map((p) => [Number(p.id), toIdentifierCode(p.code || p.name, `PROJECT${p.id}`)])
  );
  const moduleCodes = new Map<number, string>(
    modules.map((m) => [Number(m.id), toIdentifierCode(m.code || m.name, 'GENERAL')])
  );
  let changed = 0;
  await asyncDb.tx(async (tx) => {
    for (const row of rows) {
      const projectCode = projectCodes.get(Number(row.project_id)) || `PROJECT${row.project_id}`;
      const moduleCode = row.module_id ? moduleCodes.get(Number(row.module_id)) || 'GENERAL' : 'GENERAL';
      const next = composeCaseIdentifier(projectCode, moduleCode, Number(row.id));
      if (next !== row.external_id) {
        await updateCaseExternalId(Number(row.id), next, tx);
        changed++;
      }
    }
  });
  return changed;
}

/** 将历史项目和模块标识统一为仅使用英文的格式；同样幂等，返回实际更新的行数。 */
export async function backfillIdentifierCodes(): Promise<number> {
  const projects = await listProjectIdentifiers();
  const modules = await listModuleIdentifiers();
  let changed = 0;
  await asyncDb.tx(async (tx) => {
    for (const project of projects) {
      const next = buildProjectCode(project.code || project.name || '', Number(project.id));
      if (next !== project.code) {
        await updateProjectCode(Number(project.id), next, tx);
        changed++;
      }
    }
    for (const module of modules) {
      const next = buildModuleCode(module.code || module.name || '', Number(module.id));
      if (next !== module.code) {
        await updateModuleCode(Number(module.id), next, tx);
        changed++;
      }
    }
  });
  return changed;
}
