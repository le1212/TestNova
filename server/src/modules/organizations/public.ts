/** Organizations 窄契约：供 AI 工具与设置模块读取用户状态/活跃用户，不暴露服务与路由。 */
export { findActiveUserById, findUserDisplayName, findUserStatus } from './repositories/organizations.js';
