/** 接口测试模块对外契约（过渡）：跨模块只经本文件取读写入口，不直接指向 repositories。 */
export { findApiCaseById, findApiDefinitionById, listApiTestCaseRows } from '../repositories/cases.js';
