/**
 * 缺陷模块对外契约（过渡）：调用方只经本文件取得跨模块读写入口，不再直接指向 repositories。
 * 新调用方应优先使用 defects 的用例 service；本文件后续按 use-case 逐步替换为 service 封装。
 */
export {
  caseExistsInProject,
  defectListWhere,
  execRecordExistsInProject,
  findDefectById,
  findDefectInProject,
  findDefectProjectId,
  insertDefectCase,
  insertDefectExecRecord,
  insertDefectVersion,
  insertWatcher,
  listDefectBatchStates,
  listDefectTemplates,
  listDefectWatcherIds,
  listDefectWatchers,
  listProjectModules,
  mergeDefectLinks,
  versionExistsInProject,
} from '../repositories/index.js';
export type { DefectListFilters } from '../repositories/types.js';
