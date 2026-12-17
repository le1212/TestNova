/** 模块名称/路径 → 模块 ID 集合（含子模块）。 */
import { listProjectModuleBriefRows } from '../modules/modtree/public.js';

/** 把模块名称或路径解析为模块 ID 集合（含子模块）；仅读取，不创建模块。 */
export async function resolveModuleIds(projectId: number, modulePath: string): Promise<{ ids: number[]; paths: string[] }> {
  const rows = await listProjectModuleBriefRows(projectId);
  const nameById = new Map<number, string>();
  const parentById = new Map<number, number | null>();
  rows.forEach((r) => {
    nameById.set(Number(r.id), String(r.name));
    parentById.set(Number(r.id), r.parent_id ? Number(r.parent_id) : null);
  });
  const pathOf = (id: number): string => {
    const parts: string[] = [];
    let current: number | null = id;
    let guard = 0;
    while (current && guard < 8) {
      parts.unshift(nameById.get(current) || '');
      current = parentById.get(current) ?? null;
      guard++;
    }
    return parts.join(' / ');
  };
  const compact = (s: string) => s.replace(/\s*[/>＞／]\s*/g, '/').toLowerCase();
  const target = compact(modulePath);
  const allPaths = rows.map((r) => ({ id: Number(r.id), path: pathOf(Number(r.id)) }));
  const roots = new Set(
    allPaths.filter((r) => compact(r.path) === target || compact(nameById.get(r.id) || '') === target).map((r) => r.id)
  );
  if (!roots.size) {
    // 找不到时给顶层模块名做提示（用户口中的模块通常是顶层名称）
    const topLevel = rows.filter((r) => !r.parent_id).map((r) => String(r.name));
    return { ids: [], paths: topLevel.length ? topLevel : allPaths.map((r) => r.path) };
  }
  // 命中模块连同其子模块一起纳入筛选
  const ids = new Set<number>(roots);
  for (const row of rows) {
    let current: number | null = row.parent_id ? Number(row.parent_id) : null;
    let guard = 0;
    while (current && guard < 8) {
      if (roots.has(current)) {
        ids.add(Number(row.id));
        break;
      }
      current = parentById.get(current) ?? null;
      guard++;
    }
  }
  return { ids: [...ids], paths: allPaths.map((r) => r.path) };
}
