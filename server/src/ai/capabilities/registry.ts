/** AI 能力注册表：启动时注册，按 id 查找，向客户端暴露元数据。 */
import type { AiCapabilityDefinition } from './types.js';

const capabilities = new Map<string, AiCapabilityDefinition>();

export function registerCapability(definition: AiCapabilityDefinition): void {
  if (!definition.id || (!definition.run && !definition.job)) throw new Error('AI capability requires id and run or job');
  if (capabilities.has(definition.id)) throw new Error(`Duplicate AI capability: ${definition.id}`);
  capabilities.set(definition.id, definition);
}

export function getCapability(id: string): AiCapabilityDefinition | undefined {
  return capabilities.get(id);
}

/** 对外元数据：不包含 run/read 等函数，便于前端按能力渲染入口。 */
export function listCapabilities() {
  return [...capabilities.values()]
    .map((definition) => ({
      id: definition.id,
      label: definition.label,
      description: definition.description,
      inputSchema: definition.inputSchema,
      mode: definition.job ? 'job' : 'sync',
      supportsRead: Boolean(definition.read),
      jobOperations: definition.job
        ? {
            create: true,
            read: true,
            cancel: Boolean(definition.job.cancel),
            consume: Boolean(definition.job.consume),
            latest: Boolean(definition.job.latest),
          }
        : null,
      timeoutMs: definition.timeoutMs ?? 120_000,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

/** 仅供隔离测试重置注册表。 */
export function resetCapabilitiesForTest(): void {
  capabilities.clear();
}
