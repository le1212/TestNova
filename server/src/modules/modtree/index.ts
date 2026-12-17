/**
 * ModTree（用例模块树）模块 public API：模块树读模型与增删改的仓储入口。
 * 业务模块、AI 工具、MCP 与导入管线经本文件或 public.ts 取数；模块无 HTTP 路由。
 */
export {
  deleteModule,
  findBusinessDomainById,
  findMaxModuleSort,
  findModuleByParentAndName,
  findModuleBriefById,
  findModuleInProject,
  insertModule,
  listModuleCatalogRows,
  listModuleIdParents,
  listModuleTreeRows,
  listProjectModuleBriefRows,
  moduleHasChildren,
  moduleInUse,
  moveCasesToModule,
  updateModule,
  updateModuleCode,
} from './repositories/modules.js';
export type {
  ModuleBriefRow,
  ModuleIdParentRow,
  ModuleNameParentRow,
  ModuleTreeRow,
} from './repositories/modules.js';
