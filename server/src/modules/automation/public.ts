/**
 * Automation 窄契约：供接口测试模块与全局 Mock 引擎复用请求插值、断言、
 * 环境变量加解密等执行内核，不暴露路由。
 */
export {
  assertValue,
  checkAssertions,
  decryptVariables,
  encryptVariables,
  evaluateApiAssertions,
  getPath,
  headerValue,
  interpolate,
  json,
  loadProjectVariables,
  resolveAutomationUrl,
} from './services/automationShared.js';
export type {
  ApiAssertionDetail,
  Assertion,
  AssertionResponse,
  JsonRecord,
} from './services/automationShared.js';
