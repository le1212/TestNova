/** 原型域服务共享类型与错误 helper。 */
import { ApiError } from '../../../errors.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import type { AuthedUser } from '../../../auth.js';
import { ZipSafetyError, XdpacksParseError } from './index.js';
import * as prototypesRepo from '../repositories/prototypes.js';
/** 画板文件定位与 MIME 判定复用既有原型存储实现（路由只做文件流输出）。 */
export { contentTypeOf, resolveBoardFile } from './index.js';

export type PrototypeActor = Pick<AuthedUser, 'id' | 'username' | 'display_name'>;

export interface UploadedFileRef {
  path: string;
  originalName: string;
}

export interface PrototypeUploadInput {
  name: string;
  versionLabel: string;
  zipFile: UploadedFileRef | null;
  imageFiles: UploadedFileRef[];
}

export function fail(status: number, message: string, body?: Record<string, unknown>): never {
  throw new ApiError(status, message, body);
}

export function actorName(actor: PrototypeActor): string {
  return actor.display_name || actor.username;
}

export async function assertProjectAccess(actor: PrototypeActor, projectId: number): Promise<void> {
  if (!(await canAccessProjectAsync(actor.id, projectId))) fail(403, '没有访问该项目的权限');
}

/** 项目归属校验：body/query 里的 project_id 必填且当前用户可见。 */
export async function requireProjectId(actor: PrototypeActor, rawProjectId: unknown): Promise<number> {
  const projectId = Number(rawProjectId || 0);
  if (!projectId) fail(400, '缺少项目 ID');
  await assertProjectAccess(actor, projectId);
  return projectId;
}

export async function loadPrototype(prototypeId: number): Promise<prototypesRepo.PrototypeListRow> {
  const prototype = await prototypesRepo.findPrototypeById(prototypeId);
  if (!prototype) fail(404, '原型不存在');
  return prototype;
}

/** 先按 id 加载（不存在同形 404），再校验项目归属；与旧路由的判定顺序一致。 */
export async function requirePrototype(actor: PrototypeActor, prototypeId: number): Promise<prototypesRepo.PrototypeListRow> {
  const prototype = await loadPrototype(prototypeId);
  await assertProjectAccess(actor, prototype.project_id);
  return prototype;
}

/** 导入/版本/同步链路的既有异常映射：保持旧路由 sendRouteError 的状态码与文案。 */
export function rethrowPrototypeError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  if (error instanceof ZipSafetyError || error instanceof XdpacksParseError) fail(400, error.message);
  const message = error instanceof Error ? error.message : String(error || '未知错误');
  if (message === '原型不存在') fail(404, message);
  if (/ENOENT|指定路径不是目录|目录内没有/.test(message)) fail(400, `目录导入失败：${message}`);
  if (error instanceof Error) {
    if (!error.message) fail(500, '服务器内部错误');
    throw error;
  }
  fail(500, message || '服务器内部错误');
}

/* ---------- 原型列表 / 详情 / 登记 / 修改 / 删除 ---------- */
