/**
 * 用例子路由兼容出口：留痕与编辑资格实现已下沉到 services/cases.ts，
 * 这里只保留既有导入路径，避免 AI / MCP / 服务层调用方同步改动。
 */
export {
  canEditCaseUser,
  describeCaseValue,
  logCaseAction,
  stepsText,
  toCaseFieldChanges,
} from '../services/index.js';
export type { CaseFieldChange } from '../services/index.js';
