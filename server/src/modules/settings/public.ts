/** Settings 窄契约：仅暴露被通知/质量摘要等全局服务复用的 settings KV 读写，不拉入完整设置服务图。 */
export { findSettingValue, upsertSettingValue } from './repositories/settingsStore.js';
