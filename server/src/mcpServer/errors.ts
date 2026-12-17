/** MCP 工具错误：区分用户可见的输入/权限错误与内部异常（内部异常只留日志不外泄细节）。 */
export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpToolError';
  }
}
