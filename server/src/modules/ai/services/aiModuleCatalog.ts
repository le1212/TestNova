/** AI 提示词模块目录：模块行 → 可读路径（保持既有 8 级防御上限）。 */
import { listModuleCatalogRows } from '../../modtree/public.js';

export async function buildModuleCatalog(projectId: number): Promise<Array<{ id: number; path: string }>> {
  const rows = await listModuleCatalogRows(projectId);
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  return rows.map((row) => {
    const path: string[] = [];
    let current: (typeof rows)[number] | undefined = row;
    let guard = 0;
    while (current && guard < 8) {
      path.unshift(String(current.name));
      current = current.parent_id ? byId.get(Number(current.parent_id)) : undefined;
      guard++;
    }
    return { id: Number(row.id), path: path.join(' / ') };
  });
}
