/** 缺陷编号工具（纯函数）：项目码前缀与 BUG-{code}-{5位} 编号。 */

/** 项目码前缀：非字母数字字符剔除后大写，空码回落 P{projectId}。 */
export function projectCodePrefix(code: string | undefined, projectId: number): string {
  return String(code || `P${projectId}`).replace(/[^A-Za-z0-9]/g, '').toUpperCase() || `P${projectId}`;
}

/** 由前缀与缺陷 id 拼编号（BUG-{项目码}-{5位id}）：创建/导入/禅道同步三条写入口共用。 */
export function defectNoFromPrefix(prefix: string, id: number): string {
  return `BUG-${prefix}-${String(id).padStart(5, '0')}`;
}
