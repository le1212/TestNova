/** ModTree（用例模块树）窄契约：供 AI 工具、MCP、导入管线与各业务模块读写模块树，不暴露路由。 */
export {
  deleteModule,
  findBusinessDomainById,
  findMaxModuleSort,
  findModuleByParentAndName,
  findModuleBriefById,
  findModuleInProject,
  findModuleProjectId,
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
