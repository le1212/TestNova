/** AI 窄契约：仅暴露用量记账等被其他模块/适配层直接引用的轻量服务，避免经 index 拉入完整仓储图。 */
export { getAiUsageSummary, recordAiUsage, startAiUsageRetention } from './services/aiUsage.js';
